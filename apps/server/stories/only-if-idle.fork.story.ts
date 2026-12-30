import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const IDLE = { onlyIfIdle: true };
const NOT_IDLE = /It stays as it is/;

// An action for many threads was chosen on another screen a while ago.
describe("Fork spec: archive and settle only if idle", () => {
  it.effect(
    "leaves a run alone that started after the client looked, and takes it once idle",
    () => {
      const story = Story.make({ name: "only-if-idle-running" });
      const t1 = Thread.ref("idle-running");
      return story(
        Story.runningTurn(t1, "started on another machine"),
        Story.when(Thread.archive(t1, IDLE)),
        Story.rejected("OrchestratorDispatchError", NOT_IDLE),
        Story.runs(t1, ["running"]),
        Story.projection(t1, (p) => assert.isNull(p.thread.archivedAt)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.when(Thread.archive(t1, IDLE)),
        Story.call(Provider.unloadThread, { threadId: t1 }),
        Story.succeed(Provider.unloadThread),
        Story.projection(t1, (p) => assert.isNotNull(p.thread.archivedAt)),
      );
    },
  );

  it.effect("keeps the messages that Stop held in the queue", () => {
    const story = Story.make({ name: "only-if-idle-held" });
    const t1 = Thread.ref("idle-held");
    return story(
      Story.runningTurn(t1, "active"),
      // A plain settle cancels this one, because no person wrote it.
      Story.when(
        Thread.queue(t1, "agent message", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: Thread.ref("idle-sender"),
        }),
      ),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1)),
      Story.when(Thread.archive(t1, IDLE)),
      Story.rejected("OrchestratorDispatchError", NOT_IDLE),
      Story.when(Thread.settle(t1, IDLE)),
      Story.rejected("OrchestratorDispatchError", NOT_IDLE),
      Story.runs(t1, ["interrupted", "queued:held"]),
    );
  });

  it.effect("leaves a thread alone while its side chat works", () => {
    const story = Story.make({ name: "only-if-idle-side-chat" });
    const parent = Thread.ref("idle-parent");
    const side = Thread.ref("idle-side");
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.call(Provider.forkThread, { threadId: side }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(side, /side question/),
      Story.when(Thread.archive(parent, IDLE)),
      Story.rejected("OrchestratorDispatchError", NOT_IDLE),
      Story.runs(side, ["running"]),
      Story.projection(parent, (p) => assert.isNull(p.thread.archivedAt)),
    );
  });
});
