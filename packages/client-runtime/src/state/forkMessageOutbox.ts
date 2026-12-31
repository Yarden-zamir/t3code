import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { threadOutboxRetryDelayMs } from "./threadOutbox.ts";

/** Fork: messages to existing threads that wait on disk until their machine takes them. */
export interface WaitingMessage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
}

/** `unclear` is a failure that a dead connection can cause, although it still counts as connected. */
export type MessageDelivery =
  | { readonly type: "sent" | "retry" }
  | { readonly type: "refused" | "unclear"; readonly reason: string };

/** About a minute, with the growing delay between them. */
const UNCLEAR_TRIES = 6;

/**
 * Keeps the messages of a thread in order and sends one at a time. A message is on disk before `add`
 * resolves, and leaves only when it was sent or `giveBack` took it. `deliver` has to send the same
 * command id each time, because an answer can get lost.
 */
export function createMessageOutbox<Message extends WaitingMessage>(ports: {
  readonly read: () => Promise<ReadonlyArray<Message>>;
  readonly write: (messages: ReadonlyArray<Message>) => Promise<void>;
  readonly isReady: (environmentId: EnvironmentId) => boolean;
  readonly deliver: (message: Message) => Promise<MessageDelivery>;
  readonly giveBack: (message: Message, reason: string) => void;
  readonly onWaitingChange: (messages: ReadonlyArray<Message>) => void;
}) {
  let waiting: ReadonlyArray<Message> = [];
  let changes: Promise<unknown> = Promise.resolve();
  let started: Promise<void> | undefined;
  const busy = new Set<MessageId>();
  const tries = new Map<MessageId, number>();

  const show = (messages: ReadonlyArray<Message>) => {
    waiting = messages;
    ports.onWaitingChange(messages);
    drain();
  };

  /** One change at a time, on disk first. */
  const change = (next: (current: ReadonlyArray<Message>) => ReadonlyArray<Message>) => {
    const result = changes.then(async () => {
      const messages = next(waiting);
      await ports.write(messages);
      show(messages);
    });
    changes = result.catch(() => undefined);
    return result;
  };

  const forget = (message: Message) => {
    tries.delete(message.messageId);
    const without = (current: ReadonlyArray<Message>) =>
      current.filter((each) => each.messageId !== message.messageId);
    // A file that keeps it is written again later. The server knows its command id by then.
    return change(without).catch(() => show(without(waiting)));
  };

  const attempt = async (message: Message) => {
    const { messageId, environmentId } = message;
    const delivery = await ports.deliver(message).catch(() => ({ type: "retry" }) as const);
    if (!waiting.some((each) => each.messageId === messageId)) return;
    if (delivery.type === "sent") return forget(message);
    const ready = ports.isReady(environmentId);
    const count = ready ? (tries.get(messageId) ?? 0) + 1 : 1;
    if (delivery.type === "refused" || (delivery.type === "unclear" && count > UNCLEAR_TRIES)) {
      ports.giveBack(message, delivery.reason);
      return forget(message);
    }
    tries.set(messageId, count);
    // oxlint-disable-next-line effecttsgo/global-timers -- plain callbacks, so both phone clients can use it
    await new Promise((resolve) => setTimeout(resolve, threadOutboxRetryDelayMs(count)));
  };

  /** Call when a machine may have become ready. */
  function drain() {
    const threads = new Set<string>();
    for (const message of waiting) {
      const thread = `${message.environmentId}:${message.threadId}`;
      if (threads.has(thread)) continue;
      threads.add(thread);
      if (busy.has(message.messageId) || !ports.isReady(message.environmentId)) continue;
      busy.add(message.messageId);
      void attempt(message).finally(() => {
        busy.delete(message.messageId);
        drain();
      });
    }
  }

  /** Reads what an earlier start of the app left. A failed read is tried again by the next call. */
  const start = () =>
    (started ??= ports.read().then(show, (error: unknown) => {
      started = undefined;
      throw error;
    }));

  return {
    start,
    drain,
    add: async (message: Message) => {
      await start();
      await change((current) => [...current, message]);
    },
    /** Drops the messages of a machine that was removed, and returns them. */
    removeEnvironment: async (environmentId: EnvironmentId) => {
      await start();
      const removed = waiting.filter((message) => message.environmentId === environmentId);
      if (removed.length > 0) {
        await change((current) =>
          current.filter((message) => message.environmentId !== environmentId),
        );
      }
      return removed;
    },
  };
}
