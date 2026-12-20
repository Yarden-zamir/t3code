import { assert, describe, it } from "@effect/vitest";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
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
        Story.rejected("OrchestratorDispatchError", /first turn is still running/),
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

  it.effect("carries the parent's context into a nested side chat without a native fork", () => {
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
    "a side chat started inside a side chat while its root archives never stays live",
    () => {
      const parent = Thread.ref("nested-race-parent");
      const side = Thread.ref("nested-race-side");
      const nested = Thread.ref("nested-race-nested");
      let context: CommandContext | undefined;
      let armed = false;
      let fork: Fiber.Fiber<unknown, unknown> | undefined;
      let forkExit: Exit.Exit<unknown, unknown> | undefined;
      const story = Story.make({
        name: "nested-side-chats-race",
        settings: { nestedSideChatsEnabled: true },
        // The archive reads its side chats under the root's lock only; the fork starts right after.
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
                fork = yield* Effect.forkDetach(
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
                for (let turn = 0; turn < 500 && fork.pollUnsafe() === undefined; turn += 1) {
                  yield* Effect.yieldNow;
                }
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
