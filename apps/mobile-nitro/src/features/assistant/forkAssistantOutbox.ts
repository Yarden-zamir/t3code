import { setBackgroundUse } from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createMessageOutbox,
  type MessageDelivery,
} from "@t3tools/client-runtime/state/fork-message-outbox";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { shouldRetryThreadOutboxDelivery } from "@t3tools/client-runtime/state/thread-outbox";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { restoreAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { clearWhenEnvironmentRemoved } from "../../connection/environmentOwnedData.ts";
import { m } from "../../i18n/messages.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import {
  discardAttachmentFiles,
  keepAttachmentFiles,
  SavedDraftAttachment,
} from "../../state/attachmentCache.ts";
import {
  type DraftAttachment,
  restoreDraftAttachments,
  uploadAttachmentsForSend,
} from "../../state/composerAttachments.ts";
import { restoreComposerDraft } from "../../state/composerDrafts.ts";
import { environmentPresentations, environmentShell } from "../../state/environments.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, sessionHasScope } from "../../state/server.ts";
import { threadOutboxAtom } from "../../state/threadOutbox.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { alert } from "../../ui/uikit.ts";
import { saveAssistantSettings } from "./forkAssistant.ts";

/**
 * Fork: messages of the assistant panel to an existing thread. The app's own outbox takes only new
 * threads, and its composer keeps a message on screen until it left, which a closed panel cannot.
 */
const OUTBOX_FILE = "fork-assistant-outbox.json";
const BACKGROUND_USE = Symbol("fork-assistant");

const AssistantMessage = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  /** The same for each try. The server runs a command once. */
  commandId: CommandId,
  text: Schema.String,
  attachments: Schema.Array(SavedDraftAttachment),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
type AssistantMessage = typeof AssistantMessage.Type;

const decodeFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ messages: Schema.Array(Schema.Unknown) })),
);
const isAssistantMessage = Schema.is(AssistantMessage);
const encodeFile = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ messages: Schema.Array(AssistantMessage) })),
);

const readyAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentShell.statusAtom(environmentId)) === "live" &&
      get(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected" &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      ),
  ),
);
const waitingEnvironmentsAtom = Atom.make<ReadonlyArray<EnvironmentId>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:assistant-outbox-environments"),
);
const readyEnvironmentsAtom = Atom.make((get) =>
  get(waitingEnvironmentsAtom)
    .filter((environmentId) => get(readyAtom(environmentId)))
    .join(" "),
).pipe(Atom.withLabel("fork:assistant-outbox-ready"));

async function deliver(message: AssistantMessage): Promise<MessageDelivery> {
  const { environmentId, threadId } = message;
  const uploaded = await uploadAttachmentsForSend(environmentId, message.attachments);
  if (uploaded._tag === "Failed") {
    return uploaded.temporary ? { type: "retry" } : { type: "unclear", reason: uploaded.message };
  }
  const thread = appAtomRegistry.get(
    environmentThreadShells.threadShellAtom({ environmentId, threadId }),
  );
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId,
      input: {
        commandId: message.commandId,
        creationSource: "mobile",
        threadId,
        message: {
          messageId: message.messageId,
          role: "user",
          text: restoreAttachmentOnlyBootstrapPrompt(message.text, uploaded.references.length > 0),
          attachments: uploaded.references,
        },
        runtimeMode: thread?.runtimeMode ?? message.runtimeMode,
        interactionMode: thread?.interactionMode ?? message.interactionMode,
        // The app's own setting for a message to a working thread.
        dispatchMode: readPreferences().followUpBehavior === "queue" ? "queue" : "auto",
        resendAfterSocketLoss: false,
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Success") {
    discardAttachmentFiles(message.attachments);
    return { type: "sent" };
  }
  const error = Cause.squash(result.cause);
  if (Cause.hasInterrupts(result.cause) || shouldRetryThreadOutboxDelivery(error)) {
    return { type: "retry" };
  }
  return {
    type: "refused",
    reason:
      error instanceof Error ? (errorDisplayMessage(error, m) ?? error.message) : String(error),
  };
}

const outbox = createMessageOutbox<AssistantMessage>({
  read: async () => {
    const raw = await t3Platform().readDocumentFile(OUTBOX_FILE);
    const file = raw === undefined ? Option.none() : decodeFile(raw);
    return Option.isSome(file) ? file.value.messages.filter(isAssistantMessage) : [];
  },
  write: (messages) => t3Platform().writeDocumentFile(OUTBOX_FILE, encodeFile({ messages })),
  isReady: (environmentId) => appAtomRegistry.get(readyAtom(environmentId)),
  deliver,
  // The thread's composer gets it, so nothing is lost.
  giveBack: (message, reason) => {
    const key = `${message.environmentId}:${message.threadId}`;
    restoreComposerDraft(key, message.text, []);
    restoreDraftAttachments(key, message.environmentId, message.attachments);
    alert(
      m(msg("Your message was not sent")),
      `${reason}\n${m(msg("It is in the thread’s composer."))}`,
    );
  },
  onWaitingChange: (messages) => {
    const environmentIds = [...new Set(messages.map(({ environmentId }) => environmentId))];
    // Keeps the connection of these machines while the app is in the background.
    setBackgroundUse(BACKGROUND_USE, environmentIds);
    appAtomRegistry.set(waitingEnvironmentsAtom, environmentIds);
  },
});
let isWatching = false;

/** Sends what an earlier start of the app left, as its machine connects. */
export function startAssistantOutbox(): Promise<void> {
  if (!isWatching) {
    isWatching = true;
    appAtomRegistry.subscribe(readyEnvironmentsAtom, outbox.drain);
    // Each new thread of this phone passes here, from the app and from the panel.
    let count = 0;
    appAtomRegistry.subscribe(threadOutboxAtom, (chats) => {
      const added = chats.length > count;
      count = chats.length;
      const newest = chats.at(-1);
      if (!added || newest === undefined) return;
      const { environmentId, projectId } = newest;
      saveAssistantSettings({ lastProject: { environmentId, projectId } });
    });
  }
  return outbox.start();
}

/** Resolves once the message is on disk. Rejects when it could not be saved. */
export async function enqueueAssistantMessage(
  message: Omit<AssistantMessage, "messageId" | "commandId" | "attachments"> & {
    readonly attachments: ReadonlyArray<DraftAttachment>;
  },
): Promise<void> {
  await startAssistantOutbox();
  await outbox.add({
    ...message,
    messageId: MessageId.make(randomUUID()),
    commandId: CommandId.make(randomUUID()),
  });
  void keepAttachmentFiles(message.attachments);
}

clearWhenEnvironmentRemoved(async (environmentId) => {
  for (const message of await outbox.removeEnvironment(environmentId)) {
    discardAttachmentFiles(message.attachments);
  }
});
