import {
  assistantMessageText,
  screenTextDocument,
} from "@t3tools/client-runtime/state/fork-assistant";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VcsListRefsResult } from "@t3tools/contracts/git";
import type { AssistantPanelState } from "app-t3assistant";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import {
  activeNavigationRouteAtom,
  openAppLink,
  openNewChatWithDraft,
} from "../../navigation/rootNavigation.ts";
import { openForkThread } from "../../navigation/forkThreadLink.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import {
  addSharedAttachmentFiles,
  type DraftAttachment,
  moveDraftAttachments,
  readDraftAttachments,
  restoreDraftAttachments,
  takeDraftAttachments,
} from "../../state/composerAttachments.ts";
import { readComposerDraft } from "../../state/composerDrafts.ts";
import {
  type NewChatDraft,
  newChatDraftAtom,
  newChatSent,
  restoreUnsentNewChats,
  startNewChat,
} from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { readEnvironmentReady } from "../../state/threadOutbox.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { mergeSharedText } from "../sharing/incomingShareModel.ts";
import { t3Assistant } from "./forkAssistant.ts";
import { enqueueAssistantMessage } from "./forkAssistantOutbox.ts";

export type AssistantTarget =
  | { readonly type: "project"; readonly project: EnvironmentProject }
  | { readonly type: "thread"; readonly thread: EnvironmentThreadShell };

/** What the owner sends: the typed text and the content of the pills that are still on. */
export interface AssistantMessage {
  readonly typed: string;
  readonly panel: AssistantPanelState;
  readonly screenshot: boolean;
  readonly screenText: boolean;
  readonly sharedText: boolean;
  readonly sharedImage: boolean;
}

/** `failure` is what the panel shows; it then keeps everything. */
export type AssistantOutcome =
  | { readonly failure: string }
  | { readonly failure: null; readonly openThread: () => void };

const REFS_TIMEOUT_MS = 10_000;

const isScratch = (project: EnvironmentProject) =>
  isScratchProject(
    project,
    appAtomRegistry.get(serverEnvironment.configValueAtom(project.environmentId))
      ?.scratchWorkspaceRoot,
  );

/** The project's branches. Mounted while the panel shows the project, so a send finds them. */
export const projectRefsAtom = (project: EnvironmentProject) =>
  vcsEnvironment.listRefs({
    environmentId: project.environmentId,
    input: { cwd: project.workspaceRoot, limit: 100 },
  });

function readRefs(project: EnvironmentProject) {
  const atom = projectRefsAtom(project);
  return new Promise<VcsListRefsResult | null>((resolve) => {
    let done = false;
    let unsubscribe = () => {};
    const finish = (value: VcsListRefsResult | null) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      queueMicrotask(() => unsubscribe());
      resolve(value);
    };
    const timeout = setTimeout(() => finish(null), REFS_TIMEOUT_MS);
    unsubscribe = appAtomRegistry.subscribe(
      atom,
      (result) => {
        if (AsyncResult.isSuccess(result)) finish(result.value);
        else if (AsyncResult.isFailure(result) && !result.waiting) finish(null);
      },
      { immediate: true },
    );
  });
}

/**
 * Writes the attached content to files of a draft of its own, and returns that and the text. Until
 * here the content is only in memory. Throws, with nothing left behind, when a file cannot be attached.
 */
async function stageMessage(
  environmentId: EnvironmentId,
  message: AssistantMessage,
): Promise<{ readonly key: string; readonly text: string }> {
  const key = `fork-assistant:${randomUUID()}`;
  const { panel } = message;
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const takesFiles = config?.environment.capabilities.fileAttachments !== undefined;
  const screenText = message.screenText
    ? screenTextDocument({
        appName: panel.appName,
        appPackage: panel.appPackage,
        text: panel.screenText,
      })
    : null;
  const fileURLs: string[] = [];
  try {
    // First, because the panel can close while the rest waits.
    if (message.sharedImage) fileURLs.push(await t3Assistant().saveImage("sharedImage"));
    if (message.screenshot) fileURLs.push(await t3Assistant().saveImage("screenshot"));
    // After a cold start this puts saved files into their drafts, and would take the staged ones too.
    await restoreUnsentNewChats();
    if (fileURLs.length > 0) {
      const added = await addSharedAttachmentFiles({ key, environmentId, fileURLs });
      if (added.addedCount < fileURLs.length) {
        throw new Error(added.warnings[0] ?? m(msg("The image could not be attached.")));
      }
    }
    if (screenText !== null && takesFiles) {
      const id = randomUUID();
      const path = `composer-attachments/${id}-screen-text.txt`;
      await t3Platform().writeCacheFile(path, screenText);
      const file: DraftAttachment = {
        id,
        kind: "file",
        path,
        name: "screen-text.txt",
        mimeType: "text/plain;charset=utf-8",
        sizeBytes: new TextEncoder().encode(screenText).byteLength,
        width: 0,
        height: 0,
        thumbnailPath: "",
      };
      restoreDraftAttachments(key, environmentId, [...readDraftAttachments(key), file]);
    }
  } catch (error) {
    takeStaged(key, environmentId).discard();
    throw error;
  } finally {
    for (const url of fileURLs) {
      void t3Platform()
        .removeFileAtUri(url)
        .catch(() => undefined);
    }
  }
  return {
    key,
    text: assistantMessageText({
      typed: message.typed,
      sharedText: message.sharedText ? panel.sharedText : null,
      screenText: takesFiles ? null : screenText,
    }),
  };
}

/** Takes the staged files out of the draft for a send. */
function takeStaged(key: string, environmentId: EnvironmentId) {
  const attachments = readDraftAttachments(key);
  const release = takeDraftAttachments(key, environmentId, attachments);
  return {
    attachments,
    release,
    discard: () => {
      release();
      discardAttachmentFiles(attachments);
    },
  };
}

const failureText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function sendAssistantMessage(
  target: AssistantTarget,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  try {
    return target.type === "thread"
      ? await sendToThread(target.thread, message)
      : await sendToNewThread(target.project, message);
  } catch (error) {
    return { failure: failureText(error) };
  }
}

async function sendToThread(
  thread: EnvironmentThreadShell,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  const { environmentId, id: threadId } = thread;
  const { key, text } = await stageMessage(environmentId, message);
  const staged = takeStaged(key, environmentId);
  try {
    await enqueueAssistantMessage({
      environmentId,
      threadId,
      text,
      attachments: staged.attachments,
      runtimeMode: thread.runtimeMode,
      interactionMode: thread.interactionMode,
    });
  } catch {
    staged.discard();
    return { failure: m(msg("The message could not be saved. Storage may be full.")) };
  }
  staged.release();
  return {
    failure: null,
    openThread: () => openForkThread({ environmentId, threadId }),
  };
}

function newDraft(project: EnvironmentProject, baseBranch: string | null): NewChatDraft {
  return {
    threadId: ThreadId.make(randomUUID()),
    environmentId: project.environmentId,
    projectId: project.id,
    workspaceMode: null,
    baseBranch,
    startFromOrigin: null,
    repositories: null,
  };
}

async function sendToNewThread(
  project: EnvironmentProject,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  const { environmentId } = project;
  const scratch = isScratch(project);
  const { key, text } = await stageMessage(environmentId, message);
  const staged = takeStaged(key, environmentId);
  // Offline the branches stay unread, and the server picks the base, as in the app's own new chat.
  const online = readEnvironmentReady(environmentId);
  const refs = scratch || !online ? null : await readRefs(project);
  if (!scratch && online && refs === null && readEnvironmentReady(environmentId)) {
    staged.discard();
    return { failure: m(msg("T3 Code couldn't read the project's branches. Try again.")) };
  }
  const draft = newDraft(project, refs?.refs.find((branch) => branch.isDefault)?.name ?? null);
  const { threadId } = draft;
  let result: Awaited<ReturnType<typeof startNewChat>>;
  try {
    result = await startNewChat({
      draft,
      text,
      attachments: staged.attachments,
      currentBranch: refs?.refs.find((branch) => !branch.isRemote && branch.current)?.name ?? null,
      isGitRepo: scratch ? false : (refs?.isRepo ?? null),
      tracksGitRepositories: (project.trackedFolders?.length ?? 0) > 0,
    });
  } catch (error) {
    staged.discard();
    throw error;
  }
  if (result.failure !== null) {
    staged.discard();
    return { failure: result.failure };
  }
  staged.release();
  return {
    failure: null,
    // A thread that waits for its machine is only a row in the list. One that starts now may not
    // exist on the server yet, and `openForkThread` would call it deleted.
    openThread: result.queued
      ? () => openAppLink({ kind: "chats" })
      : () => openAppLink({ kind: "thread", environmentId, threadId }),
  };
}

/** Moves the message into the app's composer, unsent, and brings the app to the front. */
export async function continueInApp(
  target: AssistantTarget,
  message: AssistantMessage,
): Promise<string | null> {
  const environmentId =
    target.type === "thread" ? target.thread.environmentId : target.project.environmentId;
  const draft = target.type === "thread" ? null : newDraft(target.project, null);
  const ref = {
    environmentId,
    threadId: target.type === "thread" ? target.thread.id : draft!.threadId,
  };
  const key = `${environmentId}:${ref.threadId}`;
  try {
    const staged = await stageMessage(environmentId, message);
    // The composer that shows this draft takes the text too, so it changes both.
    const { queueComposerDraft } = await import("../thread/Composer.tsx");
    queueComposerDraft(ref, mergeSharedText(readComposerDraft(key).text, staged.text), "append");
    moveDraftAttachments(staged.key, key, environmentId);
  } catch (error) {
    return failureText(error);
  }
  if (draft === null) {
    openForkThread(ref);
  } else {
    // A chat that is being sent now clears its draft first.
    const open = appAtomRegistry.get(newChatDraftAtom);
    if (open !== null) await newChatSent(open.threadId);
    appAtomRegistry.set(newChatDraftAtom, draft);
    whenNavigationReady(openNewChatWithDraft);
  }
  t3Assistant().openMainWindow();
  return null;
}

/** After a cold start of the panel, the app draws its screens only when its window opens. */
function whenNavigationReady(run: () => void) {
  if (appAtomRegistry.get(activeNavigationRouteAtom).name !== null) return run();
  const unsubscribe = appAtomRegistry.subscribe(activeNavigationRouteAtom, (route) => {
    if (route.name === null) return;
    unsubscribe();
    queueMicrotask(run);
  });
}
