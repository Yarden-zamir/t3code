import { assert, describe, it, vi } from "@effect/vitest";

import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import type { CommandBuilder, CommandContext } from "../testkit/story/ThreadCommands.ts";

describe("Fork spec: side chats in side chats", () => {
  const nestedStory = Story.make({
    name: "nested-side-chats",
    settings: { nestedSideChatsEnabled: true },
  });

  it.effect("refuses a side chat in a side chat while the setting is off", () => {
    const story = Story.make({ name: "nested-side-chats-off" });
    const parent = Thread.ref("nested-off-parent");
    const side = Thread.ref("nested-off-side");
    const nested = Thread.ref("nested-off-nested");
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.call(Provider.forkThread, { threadId: side }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(side, /side question/),
      Story.emit(Provider.turnCompleted(side)),

      Story.when(Thread.fork(side, nested, { sideChat: true })),
      Story.rejected("OrchestratorDispatchError", /nestedSideChatsEnabled/),
      Story.absent(nested),
    );
  });

  it.effect(
    "starts a side chat from a finished side chat, and archives and restores the whole tree with its root",
    () => {
      const parent = Thread.ref("nested-parent");
      const side = Thread.ref("nested-side");
      const nested = Thread.ref("nested-nested");
      const fork = Thread.fork(side, nested, { sideChat: true });
      let cutRunId: RunId | undefined;
      return nestedStory(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.assistantMessage(parent, "PARENT_FACT_17")),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /side question/),

        // Its digest would hold only the side chat's own rows, not its parent's.
        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.rejected("OrchestratorDispatchError", /has no completed turn yet/),
        // A turn that was cut counts neither, also when the request names it.
        Story.emit(Provider.turnInterrupted(side)),
        Story.projection(side, (p) => {
          cutRunId = p.runs[0]!.id;
        }),
        Story.when({
          ...fork,
          build: (ctx: CommandContext, target: ThreadId, source: ThreadId) =>
            Effect.map(fork.build(ctx, target, source), (command) => ({
              ...command,
              sourcePoint: { type: "run", runId: cutRunId },
            })),
        } as CommandBuilder),
        Story.rejected("OrchestratorDispatchError", /has no completed turn yet/),
        Story.when(Thread.send(side, "side question again")),
        Story.turnStarts(side, /side question again/),
        Story.emit(Provider.turnCompleted(side)),

        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.projection(nested, (p) => {
          assert.deepEqual(p.thread.lineage, {
            parentThreadId: side,
            relationshipToParent: "fork",
            rootThreadId: parent,
            sideChat: true,
          });
        }),
        Story.when(Thread.send(nested, "nested question")),
        Story.call(Provider.forkThread, { threadId: nested }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(nested, /nested question/),
        Story.emit(Provider.turnCompleted(nested)),

        Story.when(Thread.archive(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: side }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: nested }),
        Story.succeed(Provider.unloadThread),
        Story.projection(side, (p) => assert.isNotNull(p.thread.archivedAt)),
        Story.projection(nested, (p) => assert.isNotNull(p.thread.archivedAt)),

        Story.when(Thread.unarchive(parent)),
        Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
        Story.projection(nested, (p) => assert.isNull(p.thread.archivedAt)),
      );
    },
  );

  it.effect(
    "a side chat comes back with the side chats it lives inside, never under an archived one",
    () => {
      const parent = Thread.ref("nested-restore-parent");
      const side = Thread.ref("nested-restore-side");
      const nested = Thread.ref("nested-restore-nested");
      const archived = (threadId: typeof parent) =>
        Story.projection(threadId, (p) => assert.isNotNull(p.thread.archivedAt));
      const live = (threadId: typeof parent) =>
        Story.projection(threadId, (p) => assert.isNull(p.thread.archivedAt));
      return nestedStory(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /side question/),
        Story.emit(Provider.turnCompleted(side)),
        Story.when(Thread.fork(side, nested, { sideChat: true })),

        // Restoring the middle side chat brings back the one inside it; the parent stays archived.
        Story.when(Thread.archive(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: side }),
        Story.succeed(Provider.unloadThread),
        Story.advance("1 second"),
        Story.when(Thread.unarchive(side)),
        archived(parent),
        live(side),
        live(nested),

        // Restoring the innermost side chat brings back the side chat around it.
        Story.when(Thread.archive(side)),
        archived(side),
        archived(nested),
        Story.advance("1 second"),
        Story.when(Thread.unarchive(nested)),
        archived(parent),
        live(side),
        live(nested),
      );
    },
  );

  it.effect(
    "keeps a side chat active while a side chat inside it waits on a delegated task",
    () => {
      const parent = Thread.ref("nested-busy-parent");
      const side = Thread.ref("nested-busy-side");
      const nested = Thread.ref("nested-busy-nested");
      const worker = Thread.ref("nested-busy-worker");
      return nestedStory(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /side question/),
        Story.emit(Provider.turnCompleted(side)),
        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.when(Thread.send(nested, "nested question")),
        Story.call(Provider.forkThread, { threadId: nested }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(nested, /nested question/),
        Story.when(Thread.delegate(nested, "keep working", { as: worker })),
        Story.call(Provider.startTurn, { threadId: worker, text: /keep working/ }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(worker)),
        Story.emit(Provider.turnCompleted(nested)),

        // Archiving the side chat around it directly would strand it, so that is refused.
        Story.when(Thread.archive(side)),
        Story.rejected("OrchestratorDispatchError", /has a side chat with running delegated tasks/),
        Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
        Story.projection(nested, (p) => assert.isNull(p.thread.archivedAt)),

        // The busy side chat stays active, and so does the side chat it lives inside.
        Story.when(Thread.archive(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.projection(parent, (p) => assert.isNotNull(p.thread.archivedAt)),
        Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
        Story.projection(nested, (p) => assert.isNull(p.thread.archivedAt)),
      );
    },
  );

  it.effect("restores the whole tree when time moves while the archive takes it", () => {
    const parent = Thread.ref("nested-clock-parent");
    const side = Thread.ref("nested-clock-side");
    const nested = Thread.ref("nested-clock-nested");
    let ticking = false;
    const story = Story.make({
      name: "nested-side-chats-clock",
      settings: { nestedSideChatsEnabled: true },
      // Each archive mutation reads its thread first; the clock moves on between them.
      wrapProjectionStore: (store) => ({
        ...store,
        getThread: (threadId) =>
          (ticking ? TestClock.adjust("1 millis") : Effect.void).pipe(
            Effect.andThen(store.getThread(threadId)),
          ),
      }),
    });
    const tick = (on: boolean) =>
      Story.projection(parent, () => {
        ticking = on;
      });
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.call(Provider.forkThread, { threadId: side }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(side, /side question/),
      Story.emit(Provider.turnCompleted(side)),
      Story.when(Thread.fork(side, nested, { sideChat: true })),

      tick(true),
      Story.when(Thread.archive(parent)),
      tick(false),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      Story.call(Provider.unloadThread, { threadId: side }),
      Story.succeed(Provider.unloadThread),
      Story.projection(side, (p) => assert.isNotNull(p.thread.archivedAt)),
      Story.projection(nested, (p) => assert.isNotNull(p.thread.archivedAt)),

      Story.when(Thread.unarchive(parent)),
      Story.projection(parent, (p) => assert.isNull(p.thread.archivedAt)),
      Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
      Story.projection(nested, (p) => assert.isNull(p.thread.archivedAt)),
    );
  });

  const portableStory = Story.make({
    name: "nested-side-chats-portable",
    settings: { nestedSideChatsEnabled: true },
    providers: {
      codex: {
        driver: "codex",
        capabilities: { threads: { canForkThread: false, canForkFromTurn: false } },
      },
    },
  });

  it.effect("carries the parent's context into a nested side chat without a native fork", () => {
    const parent = Thread.ref("nested-portable-parent");
    const side = Thread.ref("nested-portable-side");
    const nested = Thread.ref("nested-portable-nested");
    return portableStory(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.assistantMessage(parent, "PARENT_FACT_17")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /PARENT_FACT_17[\s\S]*side question/),
      Story.emit(Provider.assistantMessage(side, "SIDE_FACT_23")),
      Story.emit(Provider.turnCompleted(side)),

      Story.when(Thread.fork(side, nested, { sideChat: true })),
      Story.when(Thread.send(nested, "nested question")),
      Story.turnStarts(nested, /PARENT_FACT_17[\s\S]*SIDE_FACT_23[\s\S]*nested question/),
    );
  });

  it.effect(
    "keeps the digest a side chat started from when a nested side chat copies it without a native fork",
    () => {
      const parent = Thread.ref("nested-digest-parent");
      const side = Thread.ref("nested-digest-side");
      const nested = Thread.ref("nested-digest-nested");
      return portableStory(
        // The side chat opens during the parent's first turn, so it starts from a digest.
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.assistantMessage(parent, "PARENT_FACT_31")),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.turnStarts(side, /PARENT_FACT_31[\s\S]*side question/),
        Story.emit(Provider.assistantMessage(side, "SIDE_FACT_37")),
        Story.emit(Provider.turnCompleted(side)),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.when(Thread.send(nested, "nested question")),
        Story.turnStarts(nested, /SIDE_FACT_37[\s\S]*PARENT_FACT_31[\s\S]*nested question/),
      );
    },
  );

  it.effect(
    "drops the digest a side chat started from once that side chat cleared its context",
    () => {
      const parent = Thread.ref("nested-clear-parent");
      const side = Thread.ref("nested-clear-side");
      const nested = Thread.ref("nested-clear-nested");
      const deeper = Thread.ref("nested-clear-deeper");
      const withoutParentFact = (question: string) =>
        new RegExp(
          `^(?![\\s\\S]*PARENT_CLEARED_FACT)(?=[\\s\\S]*SIDE_AFTER_CLEAR)[\\s\\S]*${question}`,
        );
      return portableStory(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.assistantMessage(parent, "PARENT_CLEARED_FACT")),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.turnStarts(side, /PARENT_CLEARED_FACT[\s\S]*side question/),
        Story.emit(Provider.turnCompleted(side)),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(side, "start over", { freshContext: true })),
        Story.turnStarts(side, /start over/),
        Story.emit(Provider.assistantMessage(side, "SIDE_AFTER_CLEAR")),
        Story.emit(Provider.turnCompleted(side)),

        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.when(Thread.send(nested, "nested question")),
        Story.turnStarts(nested, withoutParentFact("nested question")),
        Story.emit(Provider.turnCompleted(nested)),

        Story.when(Thread.fork(nested, deeper, { sideChat: true })),
        Story.when(Thread.send(deeper, "deeper question")),
        Story.turnStarts(deeper, withoutParentFact("deeper question")),
      );
    },
  );

  it.effect("keeps the parent's later activity a side chat started from", () => {
    const parent = Thread.ref("nested-turn2-parent");
    const side = Thread.ref("nested-turn2-side");
    const nested = Thread.ref("nested-turn2-nested");
    return portableStory(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      // The side chat forks from the first turn and starts with a digest of the running second.
      Story.when(Thread.send(parent, "second work")),
      Story.turnStarts(parent, /second work/),
      Story.emit(Provider.assistantMessage(parent, "TURN_TWO_FACT_41")),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /TURN_TWO_FACT_41[\s\S]*side question/),
      Story.emit(Provider.assistantMessage(side, "SIDE_FACT_43")),
      Story.emit(Provider.turnCompleted(side)),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.fork(side, nested, { sideChat: true })),
      Story.when(Thread.send(nested, "nested question")),
      Story.turnStarts(
        nested,
        /^(?=[\s\S]*TURN_TWO_FACT_41)(?=[\s\S]*SIDE_FACT_43)[\s\S]*nested question/,
      ),
    );
  });

  it.effect("keeps what a side chat started from after its parent writes much more", () => {
    const parent = Thread.ref("nested-long-parent");
    const side = Thread.ref("nested-long-side");
    const nested = Thread.ref("nested-long-nested");
    return portableStory(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.assistantMessage(parent, "ORIGINAL_FACT_51")),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /ORIGINAL_FACT_51[\s\S]*side question/),
      Story.emit(Provider.assistantMessage(side, "SIDE_FACT_53")),
      Story.emit(Provider.turnCompleted(side)),
      // Far past the digest cap, so a fresh digest of the parent would no longer reach the fact.
      ...Array.from({ length: 45 }, (_, index) =>
        Story.emit(Provider.assistantMessage(parent, `later output ${index} ${"x".repeat(300)}`)),
      ),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.fork(side, nested, { sideChat: true })),
      Story.when(Thread.send(nested, "nested question")),
      Story.turnStarts(
        nested,
        /^(?=[\s\S]*ORIGINAL_FACT_51)(?=[\s\S]*SIDE_FACT_53)[\s\S]*nested question/,
      ),
    );
  });

  it.effect(
    "refuses a side chat from a side chat whose cleared context has no completed turn",
    () => {
      const parent = Thread.ref("nested-inflight-parent");
      const side = Thread.ref("nested-inflight-side");
      const nested = Thread.ref("nested-inflight-nested");
      const deeper = Thread.ref("nested-inflight-deeper");
      return portableStory(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.turnStarts(side, /side question/),
        Story.emit(Provider.turnCompleted(side)),
        Story.when(Thread.fork(side, nested, { sideChat: true })),
        Story.when(Thread.send(nested, "nested question")),
        Story.turnStarts(nested, /nested question/),
        Story.emit(Provider.turnCompleted(nested)),

        // Its latest stable turn predates the /clear still running, so a copy would undo the clear.
        Story.when(Thread.send(nested, "start over", { freshContext: true })),
        Story.turnStarts(nested, /start over/),
        Story.when(Thread.fork(nested, deeper, { sideChat: true })),
        Story.rejected(
          "OrchestratorDispatchError",
          /no completed turn since its context was cleared/,
        ),
        Story.absent(deeper),

        Story.emit(Provider.turnCompleted(nested)),
        Story.when(Thread.fork(nested, deeper, { sideChat: true })),
        Story.projection(deeper, (p) => assert.isTrue(p.thread.lineage.sideChat)),
      );
    },
  );

  it.effect("reads each thread's history once for a portable side chat two levels down", () => {
    const parent = Thread.ref("nested-reads-parent");
    const side = Thread.ref("nested-reads-side");
    const nested = Thread.ref("nested-reads-nested");
    const deeper = Thread.ref("nested-reads-deeper");
    let counting = false;
    const reads = new Map<string, number>();
    const story = Story.make({
      name: "nested-side-chats-reads",
      settings: { nestedSideChatsEnabled: true },
      providers: {
        codex: {
          driver: "codex",
          capabilities: { threads: { canForkThread: false, canForkFromTurn: false } },
        },
      },
      wrapProjectionStore: (store) => ({
        ...store,
        getBoundedHandoffItems: (threadId, runIds) => {
          if (counting) reads.set(threadId, (reads.get(threadId) ?? 0) + 1);
          return store.getBoundedHandoffItems(threadId, runIds);
        },
      }),
    });
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /side question/),
      Story.emit(Provider.turnCompleted(side)),
      Story.when(Thread.fork(side, nested, { sideChat: true })),
      Story.when(Thread.send(nested, "nested question")),
      Story.turnStarts(nested, /nested question/),
      Story.emit(Provider.turnCompleted(nested)),
      Story.when(Thread.fork(nested, deeper, { sideChat: true })),
      Story.projection(deeper, () => {
        counting = true;
      }),
      Story.when(Thread.send(deeper, "deeper question")),
      Story.turnStarts(deeper, /deeper question/),
      Story.projection(deeper, () => {
        counting = false;
        assert.deepEqual(Object.fromEntries(reads), { [nested]: 1, [side]: 1, [parent]: 1 });
      }),
    );
  });

  it.effect(
    "a side chat started inside a side chat while its root archives never stays live",
    () => {
      const parent = Thread.ref("nested-race-parent");
      const side = Thread.ref("nested-race-side");
      const nested = Thread.ref("nested-race-nested");
      let context: CommandContext | undefined;
      let armed = false;
      let fork: Fiber.Fiber<unknown, unknown> | undefined;
      let forkExit: Exit.Exit<unknown, unknown> | undefined;
      let forking = false;
      const forkAsksForParentLock = Deferred.makeUnsafe<void>();
      const story = Story.make({
        name: "nested-side-chats-race",
        settings: { nestedSideChatsEnabled: true },
        // Only the fork asks for the parent's lock while the archive holds it.
        extension: {
          start: (runtime) =>
            Effect.sync(() => {
              const executor = Context.get(runtime, ThreadCommandExecutor.ThreadCommandExecutor);
              const { withLock } = executor;
              const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] =
                (key, effect) =>
                  (forking && key === parent
                    ? Deferred.succeed(forkAsksForParentLock, undefined)
                    : Effect.void
                  ).pipe(Effect.andThen(withLock(key, effect)));
              vi.spyOn(executor, "withLock").mockImplementation(observeLock);
            }),
        },
        // The archive reads its side chats under the parent's lock only; the fork starts right
        // after and either finishes there or waits for that lock.
        wrapProjectionStore: (store) => ({
          ...store,
          getThreadRecords: Effect.fn("test.getThreadRecords")(
            function* (threadId, fields, filter) {
              const records = yield* store.getThreadRecords(threadId, fields, filter);
              if (
                armed &&
                threadId === side &&
                (fields as ReadonlyArray<string>).includes("contextTransfers") &&
                context
              ) {
                armed = false;
                forking = true;
                const started = yield* Effect.forkDetach(
                  context.orchestrator.dispatch({
                    type: "thread.fork",
                    commandId: context.nextCommandId("race-fork"),
                    sourceThreadId: side,
                    targetThreadId: nested,
                    sourcePoint: { type: "latest_stable" },
                    sideChat: true,
                    createdBy: "user",
                    creationSource: "web",
                  }),
                );
                fork = started;
                yield* Effect.raceFirst(
                  Deferred.await(forkAsksForParentLock),
                  Fiber.await(started).pipe(Effect.asVoid),
                );
              }
              return records;
            },
          ),
        }),
      });
      const archiveWhileForking: CommandBuilder = {
        _tag: "CommandBuilder",
        label: "thread.archive while a nested side chat forks",
        threadId: parent,
        build: (ctx, tid) =>
          Effect.sync(() => {
            context = ctx;
            armed = true;
            return {
              type: "thread.archive",
              commandId: ctx.nextCommandId("archive"),
              threadId: tid,
            };
          }),
      };
      const settleFork: CommandBuilder = {
        _tag: "CommandBuilder",
        label: "thread.unarchive once the fork settled",
        threadId: parent,
        build: Effect.fn("settleFork")(function* (ctx, tid) {
          forkExit = fork === undefined ? undefined : yield* Fiber.await(fork);
          return {
            type: "thread.unarchive",
            commandId: ctx.nextCommandId("unarchive"),
            threadId: tid,
          };
        }),
      };
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /side question/),
        Story.emit(Provider.turnCompleted(side)),

        Story.when(archiveWhileForking),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: side }),
        Story.succeed(Provider.unloadThread),
        Story.projection(side, (p) => assert.isNotNull(p.thread.archivedAt)),
        Story.when(settleFork),
        Story.projection(parent, () => {
          assert.isDefined(forkExit);
          assert.isTrue(Exit.isFailure(forkExit!));
          assert.match(
            String(Cause.squash((forkExit as Exit.Failure<unknown, unknown>).cause)),
            /OrchestratorDispatchError/,
          );
        }),
        Story.absent(nested),
      );
    },
  );
});
