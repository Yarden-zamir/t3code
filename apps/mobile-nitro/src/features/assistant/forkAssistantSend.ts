import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import type { VcsListRefsResult } from "@t3tools/contracts/git";
import type { AssistantPanelState } from "app-t3assistant";
import { T3UIKit } from "app-t3uikit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { openForkThread } from "../../navigation/forkThreadLink.ts";
import {
  activeNavigationRouteAtom,
  openAppLink,
  openNewChatWithDraft,
} from "../../navigation/rootNavigation.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import {
  type DraftAttachment,
  pickerOptions,
  removeDraftAttachment,
  restoreDraftAttachments,
  takeDraftAttachments,
  uploadAttachmentsForSend,
} from "../../state/composerAttachments.ts";
import {
  flushComposerDrafts,
  keepUnsentMessage,
  readComposerDraft,
  saveComposerDrafts,
  setNewChatTarget,
} from "../../state/composerDrafts.ts";
import { makeCaptureId } from "../../state/forkCaptures.ts";
import { type SendProblem, sendProblem } from "../../state/forkOnward.ts";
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
import { readThreadCanSteer } from "../../state/threadRun.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
  warmThread,
} from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { alert } from "../../ui/uikit.ts";
import { mergeSharedText } from "../sharing/incomingShareModel.ts";
import { guardReturnedDraft, tellProblem } from "../upNext/forkUpNextSend.ts";
import { assistantPanelAtom, t3Assistant } from "./forkAssistant.ts";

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

/**
 * `failed` changed nothing, so the panel keeps the message. `kept` did not send either, but the
 * message is saved in the thread's composer now.
 */
export type AssistantOutcome =
  | { readonly type: "failed"; readonly reason: string }
  | { readonly type: "kept"; readonly problem: SendProblem; readonly openThread: () => void }
  | { readonly type: "sent"; readonly openThread: () => void };

const THREAD_TIMEOUT_MS = 10_000;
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
  return firstValue<Atom.Type<typeof atom>, VcsListRefsResult>(atom, REFS_TIMEOUT_MS, (result) =>
    AsyncResult.isSuccess(result)
      ? result.value
      : AsyncResult.isFailure(result) && !result.waiting
        ? null
        : undefined,
  );
}

/** The first value that `read` accepts; null after the time, or when `read` gives up with null. */
function firstValue<A, B>(
  atom: Atom.Atom<A>,
  timeoutMs: number,
  read: (value: A) => B | null | undefined,
): Promise<B | null> {
  return new Promise((resolve) => {
    let unsubscribe = () => {};
    const finish = (value: B | null) => {
      clearTimeout(timeout);
      queueMicrotask(() => unsubscribe());
      resolve(value);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);
    unsubscribe = appAtomRegistry.subscribe(
      atom,
      (value) => {
        const result = read(value);
        if (result !== undefined) finish(result);
      },
      { immediate: true },
    );
  });
}

/** Whether this opening of the panel still shows. */
const isOpen = ({ id }: AssistantPanelState) => {
  const panel = appAtomRegistry.get(assistantPanelAtom);
  return panel?.isOpen === true && panel.id === id;
};

/** A thread that takes a chat message. The input of a terminal thread is its shell. */
export const takesMessages = (thread: EnvironmentThreadShell) => !isTerminalThread(thread);

interface Staged {
  readonly text: string;
  readonly files: ReadonlyArray<DraftAttachment>;
}

/**
 * Writes the attached content to files. Until here it is only in memory. Throws, with nothing left
 * behind, when something cannot be attached.
 */
async function stageMessage(
  environmentId: EnvironmentId,
  message: AssistantMessage,
): Promise<Staged> {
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
  const urls: string[] = [];
  let files: ReadonlyArray<DraftAttachment> = [];
  try {
    // First, because the panel can close while the rest waits.
    if (message.sharedImage) urls.push(await t3Assistant().saveImage("sharedImage"));
    if (message.screenshot) urls.push(await t3Assistant().saveImage("screenshot"));
    if (urls.length > 0) {
      const options = pickerOptions(urls.length);
      const images = await new T3UIKit().importAttachmentFiles(urls, options);
      files = images.attachments.map((image) => ({ ...image, kind: "image", id: makeCaptureId() }));
      const isWhole = images.attachments.every(
        ({ kind, sizeBytes }) => kind === "image" && sizeBytes <= options.maxImageBytes,
      );
      if (!isWhole || files.length < urls.length) {
        throw new Error(m(msg("The image could not be attached.")));
      }
    }
    if (screenText !== null && takesFiles) {
      const id = makeCaptureId();
      const path = `composer-attachments/${id}-screen-text.txt`;
      await t3Platform().writeCacheFile(path, screenText);
      files = [
        ...files,
        {
          id,
          kind: "file",
          path,
          name: "screen-text.txt",
          mimeType: "text/plain;charset=utf-8",
          sizeBytes: new TextEncoder().encode(screenText).byteLength,
          width: 0,
          height: 0,
          thumbnailPath: "",
        },
      ];
    }
  } catch (error) {
    discardAttachmentFiles(files);
    throw error;
  } finally {
    for (const url of urls) {
      void t3Platform()
        .removeFileAtUri(url)
        .catch(() => undefined);
    }
  }
  return {
    files,
    text: assistantMessageText({
      typed: message.typed,
      sharedText: message.sharedText ? panel.sharedText : null,
      screenText: takesFiles ? null : screenText,
    }),
  };
}

type PutText = (ref: ScopedThreadRef, text: string) => void;

/** Loaded before the last check of the panel, so that nothing waits between that and the change. */
async function loadPutText(): Promise<PutText> {
  // After a cold start this reads the saved drafts, and would replace what is put there before.
  const [{ queueComposerDraft }] = await Promise.all([
    import("../thread/Composer.tsx"),
    restoreUnsentNewChats(),
  ]);
  return queueComposerDraft;
}

/** Puts the message, unsent, into a composer. Its files get new marks, so none uploads by itself. */
function putInComposer(ref: ScopedThreadRef, staged: Staged, putText: PutText) {
  const key = scopedThreadKey(ref);
  const before = readComposerDraft(key).text;
  const files = staged.files.map((file) => ({ ...file, id: makeCaptureId() }));
  putText(ref, mergeSharedText(before, staged.text));
  restoreDraftAttachments(key, ref.environmentId, files);
  return {
    files,
    undo: () => {
      putText(ref, before);
      for (const { id } of files) removeDraftAttachment(key, ref.environmentId, id);
    },
  };
}

const NOT_SAVED = msg("The message could not be saved. Storage may be full.");
const failed = (reason: string) => ({ type: "failed", reason }) as const;

export async function sendAssistantMessage(
  target: AssistantTarget,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  try {
    return target.type === "thread"
      ? await sendToThread(target.thread, message)
      : await sendToNewThread(target.project, message);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Sends as the composer of the thread does: its saved draft names the text and the files until the
 * server answers. Whatever does not arrive stays there, and nothing tries again by itself.
 */
async function sendToThread(
  { environmentId, id: threadId }: EnvironmentThreadShell,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  const ref = { environmentId, threadId };
  const key = scopedThreadKey(ref);
  const [staged, putText] = await Promise.all([
    stageMessage(environmentId, message),
    loadPutText(),
  ]);
  const { text, files } = staged;
  // It can be deleted while the panel is open.
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  if (thread === null || !takesMessages(thread)) {
    discardAttachmentFiles(files);
    return failed(m(msg("This place is gone. Choose another one.")));
  }
  let problem: SendProblem | null = "refused";
  if (readEnvironmentReady(environmentId)) {
    // The draft names the files, and lets go of them in the same turn, so no composer shows them.
    restoreDraftAttachments(key, environmentId, files);
    const releaseFiles = takeDraftAttachments(key, environmentId, files);
    const releaseText = keepUnsentMessage(key, text, []);
    const release = () => {
      releaseText();
      releaseFiles();
    };
    if (!(await saveComposerDrafts())) {
      release();
      discardAttachmentFiles(files);
      return failed(m(NOT_SAVED));
    }
    problem = await deliver(ref, staged).catch(() => "unconfirmed" as const);
    release();
    if (problem === null) {
      discardAttachmentFiles(files);
      // A kill before the delayed save would bring the message back as a draft.
      void flushComposerDrafts();
      return { type: "sent", openThread: () => openForkThread(ref) };
    }
  }
  const put = putInComposer(ref, staged, putText);
  if (!(await saveComposerDrafts())) {
    put.undo();
    return failed(m(NOT_SAVED));
  }
  guardReturnedDraft(key);
  if (!isOpen(message.panel))
    whenNavigationReady(() => void tellProblem(ref, thread.title, problem));
  return { type: "kept", problem, openThread: () => openForkThread(ref) };
}

async function deliver(ref: ScopedThreadRef, { text, files }: Staged): Promise<SendProblem | null> {
  const release = warmThread(ref);
  try {
    const [uploaded, thread] = await Promise.all([
      uploadAttachmentsForSend(ref.environmentId, files),
      firstValue(
        environmentThreadDetails.threadAtom(ref),
        THREAD_TIMEOUT_MS,
        (value) => value ?? undefined,
      ),
    ]);
    if (uploaded._tag === "Failed" || thread === null) return "refused";
    const result = await sendMessage({
      ...ref,
      text,
      attachments: uploaded.references,
      canSteer: readThreadCanSteer(ref),
    });
    return result === null ? "refused" : sendProblem(result);
  } finally {
    release();
  }
}

function newDraft(project: EnvironmentProject, baseBranch: string | null) {
  return {
    threadId: ThreadId.make(randomUUID()),
    environmentId: project.environmentId,
    projectId: project.id,
    workspaceMode: null,
    baseBranch,
    startFromOrigin: null,
    repositories: null,
  } satisfies NewChatDraft;
}

/** Starts it through the app's outbox, which also waits for a machine that is offline. */
async function sendToNewThread(
  { environmentId, id: projectId }: EnvironmentProject,
  message: AssistantMessage,
): Promise<AssistantOutcome> {
  const [staged, putText] = await Promise.all([
    stageMessage(environmentId, message),
    loadPutText(),
  ]);
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom({ environmentId, projectId }),
  );
  if (project === null) {
    discardAttachmentFiles(staged.files);
    return failed(m(msg("This place is gone. Choose another one.")));
  }
  const scratch = isScratch(project);
  // Offline the branches stay unread, and the server picks the base, as in the app's own new chat.
  const online = readEnvironmentReady(environmentId);
  const refs = scratch || !online ? null : await readRefs(project);
  const draft = newDraft(project, refs?.refs.find((branch) => branch.isDefault)?.name ?? null);
  const { threadId } = draft;
  const isUnread = !scratch && online && refs === null && readEnvironmentReady(environmentId);
  const result = isUnread
    ? { failure: m(msg("T3 Code couldn't read the project's branches. Try again.")) }
    : await startNewChat({
        draft,
        text: staged.text,
        attachments: staged.files,
        currentBranch:
          refs?.refs.find((branch) => !branch.isRemote && branch.current)?.name ?? null,
        isGitRepo: scratch ? false : (refs?.isRepo ?? null),
        tracksGitRepositories: (project.trackedFolders?.length ?? 0) > 0,
      });
  if (result.failure === null) {
    return {
      type: "sent",
      // A thread that waits for its machine is only a row in the list. One that starts now may not
      // exist on the server yet, and `openForkThread` would call it deleted.
      openThread: result.queued
        ? () => openAppLink({ kind: "chats" })
        : () => openAppLink({ kind: "thread", environmentId, threadId }),
    };
  }
  if (isOpen(message.panel)) {
    discardAttachmentFiles(staged.files);
    return failed(result.failure);
  }
  // Nobody can try again in a closed panel, so it waits with the app's own unsent chats.
  const put = putInComposer(draft, staged, putText);
  setNewChatTarget(draft, { attachments: put.files });
  void saveComposerDrafts();
  const reason = result.failure;
  whenNavigationReady(() => alert(m(msg("Message not sent")), reason));
  return { type: "kept", problem: "refused", openThread: () => openAppLink({ kind: "chats" }) };
}

/**
 * Moves the message into the app's composer, unsent, and brings the app to the front. It answers why
 * not. A panel that closed meanwhile, also by locking the phone, opens nothing and moves nothing.
 */
export async function continueInApp(
  target: AssistantTarget,
  message: AssistantMessage,
): Promise<string | null> {
  const draft = target.type === "thread" ? null : newDraft(target.project, null);
  const ref =
    target.type === "thread"
      ? { environmentId: target.thread.environmentId, threadId: target.thread.id }
      : { environmentId: target.project.environmentId, threadId: draft!.threadId };
  let staged: Staged;
  let putText: PutText;
  try {
    [staged, putText] = await Promise.all([
      stageMessage(ref.environmentId, message),
      loadPutText(),
    ]);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  // A chat that is being sent now clears its draft first.
  const sending = appAtomRegistry.get(newChatDraftAtom);
  if (draft !== null && sending !== null) await newChatSent(sending.threadId);
  if (!isOpen(message.panel) || !t3Assistant().openMainWindow()) {
    discardAttachmentFiles(staged.files);
    return m(msg("The panel closed before the app could open."));
  }
  putInComposer(ref, staged, putText);
  void saveComposerDrafts();
  if (draft === null) openForkThread(ref);
  else {
    appAtomRegistry.set(newChatDraftAtom, draft);
    whenNavigationReady(openNewChatWithDraft);
  }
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
