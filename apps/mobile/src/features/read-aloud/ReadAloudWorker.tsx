import { useAtomValue } from "@effect/atom-react";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { createSingletonHost } from "../../lib/singletonHost";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";
import { useVoicePreferences } from "../../state/voice-preferences";
import { readAloudController } from "./playback";
import { replyToSpeak } from "./replyToSpeak";
import { useReadAloudSettings } from "./useReadAloudSettings";

interface ReadNextReply {
  readonly threadRef: ScopedThreadRef;
  /** The sent message whose run reply is read. */
  readonly userMessageId: MessageId;
  /**
   * False until the server created the thread. A thread subscription treats a missing thread
   * as deleted and stops for good, so the watch starts only after the thread exists.
   */
  readonly armed: boolean;
}

/** Fork: threads whose next reply is read once, such as a thread the assistant panel started. */
const readNextReplyAtom = Atom.make<ReadonlyArray<ReadNextReply>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:read-aloud:next-reply"),
);

const sameThread = (left: ScopedThreadRef, right: ScopedThreadRef) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

export function readNextReply(request: Omit<ReadNextReply, "armed">): void {
  appAtomRegistry.update(readNextReplyAtom, (current) => [
    ...current.filter((entry) => !sameThread(entry.threadRef, request.threadRef)),
    { ...request, armed: false },
  ]);
}

/** Starts the watch of a requested thread once the server created it. */
export function armNextReply(threadRef: ScopedThreadRef): void {
  appAtomRegistry.update(readNextReplyAtom, (current) =>
    current.some((entry) => sameThread(entry.threadRef, threadRef) && !entry.armed)
      ? current.map((entry) =>
          sameThread(entry.threadRef, threadRef) ? { ...entry, armed: true } : entry,
        )
      : current,
  );
}

/** Drops a pending request, or the one that was just read. */
export function cancelNextReply(threadRef: ScopedThreadRef, userMessageId?: MessageId): void {
  appAtomRegistry.update(readNextReplyAtom, (current) =>
    current.filter(
      (entry) =>
        !sameThread(entry.threadRef, threadRef) ||
        (userMessageId !== undefined && entry.userMessageId !== userMessageId),
    ),
  );
}

/** True while a thread still waits for its one reply to be read. */
export function useWaitsForNextReply(threadRef: ScopedThreadRef | null): boolean {
  const pending = useAtomValue(readNextReplyAtom);
  return threadRef !== null && pending.some((entry) => sameThread(entry.threadRef, threadRef));
}

const useIsReadAloudHost = createSingletonHost("read-aloud-host");

/**
 * Reads new replies aloud for the threads that ask for it, subscribed while a thread is listed.
 * Mounted in the app root and the assistant panel; one runs. Limit: Android pauses JS timers in the
 * background, so reading needs the app or the panel on screen. Revisit if users want replies read
 * with the screen off: that needs a native player driven by the agent push notification.
 */
export function ReadAloudWorker() {
  return useIsReadAloudHost() ? <ReadAloudThreads /> : null;
}

function ReadAloudThreads() {
  const { readAloudThreads } = useVoicePreferences();
  const nextReplies = useAtomValue(readNextReplyAtom);
  return (
    <>
      {readAloudThreads.map((threadRef) => (
        <ThreadReplyReader
          key={`always:${threadRef.environmentId}:${threadRef.threadId}`}
          threadRef={threadRef}
          userMessageId={null}
        />
      ))}
      {nextReplies
        .filter(
          (entry) =>
            entry.armed && !readAloudThreads.some((ref) => sameThread(ref, entry.threadRef)),
        )
        .map((entry) => (
          <ThreadReplyReader
            key={`next:${entry.threadRef.environmentId}:${entry.threadRef.threadId}`}
            threadRef={entry.threadRef}
            userMessageId={entry.userMessageId}
          />
        ))}
    </>
  );
}

/** `userMessageId` null: every reply from now on. Otherwise: the reply to that message, then stop. */
function ThreadReplyReader(props: {
  readonly threadRef: ScopedThreadRef;
  readonly userMessageId: MessageId | null;
}) {
  const thread = useAtomValue(environmentThreadDetails.threadAtom(props.threadRef));
  const readAloudSettings = useReadAloudSettings();
  const [mountedAt] = useState(() => Date.now());
  const handledRunIds = useRef(new Set<RunId>());
  const readNewReply = useEffectEvent((current: typeof thread) => {
    if (!current) return;
    const result = replyToSpeak({
      projection: current.projection,
      after:
        props.userMessageId === null
          ? { sinceMs: mountedAt }
          : { userMessageId: props.userMessageId },
      handledRunIds: handledRunIds.current,
    });
    for (const runId of result.settledRunIds) handledRunIds.current.add(runId);
    const settledUserMessageIds =
      props.userMessageId !== null
        ? result.settledRunIds.length > 0
          ? [props.userMessageId]
          : []
        : current.projection.runs.flatMap((run) =>
            result.settledRunIds.includes(run.id) && run.userMessageId !== null
              ? [run.userMessageId]
              : [],
          );
    const clearWatches = () => {
      for (const messageId of settledUserMessageIds) cancelNextReply(props.threadRef, messageId);
    };
    if (result.reply) {
      const reply = result.reply;
      const effectiveSettings =
        readAloudSettings.provider === "off"
          ? { ...readAloudSettings, provider: "system" as const }
          : readAloudSettings;
      const readAloudId = `${props.threadRef.environmentId}:${props.threadRef.threadId}:${reply.messageId}`;
      const playback = (async () => {
        await readAloudController.start(readAloudId, reply.text, effectiveSettings);
        const snapshot = readAloudController.getSnapshot();
        if (
          effectiveSettings.provider !== "system" &&
          snapshot.id === readAloudId &&
          snapshot.status === "error"
        ) {
          await readAloudController.start(readAloudId, reply.text, {
            ...effectiveSettings,
            provider: "system",
          });
        }
      })();
      // Keep the one-shot watch alive until playback settles so async speech setup cannot leave a
      // gap where neither waiting nor playing is true. Also clears any pending assistant watch on
      // a thread already subscribed via `readAloudThreads`.
      void playback.finally(clearWatches);
    } else if (settledUserMessageIds.length > 0) {
      clearWatches();
    }
  });
  useEffect(() => {
    readNewReply(thread);
  }, [thread]);
  return null;
}
