import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import {
  createMessageOutbox,
  type MessageDelivery,
  type WaitingMessage,
} from "./forkMessageOutbox.ts";

const environmentId = EnvironmentId.make("laptop");
const message = (id: string): WaitingMessage => ({
  environmentId,
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make(id),
});

/** A phone whose file outlives the app, and a server that answers as told, then takes everything. */
function makePhone() {
  let file: ReadonlyArray<WaitingMessage> = [];
  const phone = {
    ready: true,
    answers: [] as Array<MessageDelivery>,
    sent: [] as Array<string>,
    givenBack: [] as Array<string>,
    file: () => file.map(({ messageId }) => messageId as string),
    startApp: () =>
      createMessageOutbox<WaitingMessage>({
        read: async () => file,
        write: async (messages) => {
          file = messages;
        },
        isReady: () => phone.ready,
        deliver: async ({ messageId }) => {
          phone.sent.push(messageId);
          return phone.answers.shift() ?? { type: "sent" };
        },
        giveBack: ({ messageId }) => phone.givenBack.push(messageId),
        onWaitingChange: () => {},
      }),
  };
  return phone;
}

beforeEach(() => {
  vi.useFakeTimers();
  return () => vi.useRealTimers();
});

it("tries a message again before the next one of its thread", async () => {
  const phone = makePhone();
  const outbox = phone.startApp();
  phone.answers.push({ type: "retry" });
  await outbox.add(message("first"));
  await outbox.add(message("second"));
  await vi.advanceTimersByTimeAsync(500);
  expect(phone.sent).toEqual(["first"]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(phone.sent).toEqual(["first", "first", "second"]);
  expect(phone.file()).toEqual([]);
});

it("waits offline on disk, and sends after a restart", async () => {
  const phone = makePhone();
  phone.ready = false;
  await phone.startApp().add(message("from the train"));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(phone.sent).toEqual([]);
  expect(phone.file()).toEqual(["from the train"]);

  const next = phone.startApp();
  await next.start();
  phone.ready = true;
  next.drain();
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.sent).toEqual(["from the train"]);
  expect(phone.file()).toEqual([]);
});

it("gives back only what the server refused, or what kept failing on a live connection", async () => {
  const phone = makePhone();
  const outbox = phone.startApp();
  phone.answers.push({ type: "refused", reason: "No such thread" });
  await outbox.add(message("refused"));
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.givenBack).toEqual(["refused"]);

  const unclear = { type: "unclear", reason: "Upload failed" } as const;
  phone.answers.push(unclear, unclear, unclear);
  await outbox.add(message("dying connection"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(phone.givenBack).toEqual(["refused"]);

  phone.answers.push(...Array.from({ length: 20 }, () => unclear));
  await outbox.add(message("too large"));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(phone.givenBack).toEqual(["refused", "too large"]);
  expect(phone.file()).toEqual([]);
});
