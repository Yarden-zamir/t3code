import { assert, describe, it } from "@effect/vitest";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as TerminalManager from "../src/terminal/Manager.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const IDLE = { onlyIfIdle: true };
const NOT_IDLE = /It stays as it is/;

/** The terminals of the host, with a program in one of `threads`. */
const terminalsOf = (...threads: string[]) => ({
  services: Layer.succeed(TerminalManager.TerminalManager, {
    forkMayRunProgram: ({ threadId }: { readonly threadId: string }) =>
      Effect.succeed(threads.includes(threadId) && "program"),
  } as unknown as TerminalManager.TerminalManager["Service"]),
});

// An action for many threads was chosen on another screen a while ago.
describe("Fork spec: archive and settle only if idle", () => {
  it.effect(
    "leaves a run alone that started after the client looked, and takes it once idle",
    () => {
      const story = Story.make({ name: "only-if-idle-running", extension: terminalsOf() });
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
    const story = Story.make({ name: "only-if-idle-held", extension: terminalsOf() });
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
    const story = Story.make({ name: "only-if-idle-side-chat", extension: terminalsOf() });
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

  it.effect("leaves a thread alone while a program runs in a terminal of its side chat", () => {
    const parent = Thread.ref("program-parent");
    const side = Thread.ref("program-side");
    const story = Story.make({ name: "only-if-idle-program", extension: terminalsOf(side) });
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.archive(parent, IDLE)),
      Story.rejected("OrchestratorDispatchError", NOT_IDLE),
      Story.projection(parent, (p) => assert.isNull(p.thread.archivedAt)),
      // Settle leaves the side chat as it is.
      Story.when(Thread.settle(parent, IDLE)),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      Story.projection(parent, (p) => assert.isNotNull(p.thread.settledAt)),
    );
  });

  it.effect("leaves a thread alone until it went on after its usage limit", () => {
    const t1 = Thread.ref("limited");
    const story = Story.make({
      name: "only-if-idle-limited",
      extension: { ...terminalsOf(), settings: { autoResumeLimitedThreads: true } },
    });
    return story(
      Story.runningTurn(t1, "hit the limit"),
      Story.emit(
        Provider.turnFailed(t1, {
          message: "Plan limit reached.",
          class: "usage_limit",
          resetInMs: 60_000,
        }),
      ),
      // No recovery worker runs here, so nothing is armed yet.
      Story.projection(t1, (p) => assert.isNull(p.thread.limitRecovery ?? null)),
      Story.when(Thread.settle(t1, IDLE)),
      Story.rejected("OrchestratorDispatchError", NOT_IDLE),
      Story.when(Thread.send(t1, "go on")),
      Story.turnStarts(t1, "go on"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.settle(t1, IDLE)),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      Story.projection(t1, (p) => assert.isNotNull(p.thread.settledAt)),
    );
  });
});
