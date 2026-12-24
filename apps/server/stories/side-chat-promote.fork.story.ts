import { assert, describe, it } from "@effect/vitest";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

const promote = (threadId: ThreadId): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: "thread.side-chat.promote",
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.side-chat.promote",
      commandId: ctx.nextCommandId("promote-side-chat"),
      threadId: tid,
    }),
});

describe("Fork spec: open a side chat as a full thread", () => {
  const story = Story.make({ name: "side-chat-promote" });

  it.effect("a promoted side chat is listed, stays linked, and outlives its parent", () => {
    const parent = Thread.ref("promote-parent");
    const sideChat = Thread.ref("promote-side-chat");
    let promotedAt: unknown;
    return story(
      Story.runningTurn(parent, "parent work"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, sideChat, { sideChat: true })),

      // The first message picks the side chat's context path, so promotion waits for it.
      Story.when(promote(sideChat)),
      Story.rejected("OrchestratorDispatchError", /has no message yet/),
      Story.when(promote(parent)),
      Story.rejected("OrchestratorDispatchError", /is not a side chat/),
      Story.projection(sideChat, (p) => assert.isFalse(isListedThreadLineage(p.thread.lineage))),

      Story.when(Thread.send(sideChat, "quick side question")),
      Story.call(Provider.forkThread, { threadId: sideChat }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(sideChat, /quick side question/),
      Story.emit(Provider.turnCompleted(sideChat)),

      Story.when(promote(sideChat)),
      Story.projection(sideChat, (p) => {
        assert.deepEqual(p.thread.lineage, {
          parentThreadId: parent,
          relationshipToParent: "fork",
          rootThreadId: parent,
          sideChat: false,
        });
        assert.isTrue(isListedThreadLineage(p.thread.lineage));
        promotedAt = p.thread.updatedAt;
      }),
      Story.advance("1 second"),
      Story.when(promote(sideChat)),
      Story.projection(sideChat, (p) => assert.deepEqual(p.thread.updatedAt, promotedAt)),

      Story.when(Thread.archive(parent)),
      Story.when(Thread.delete(parent)),
      Story.call(Provider.unloadThread, { threadId: parent }),
      Story.succeed(Provider.unloadThread),
      Story.projection(sideChat, (p) => {
        assert.isNull(p.thread.archivedAt);
        assert.isNull(p.thread.deletedAt);
      }),
    );
  });
});
