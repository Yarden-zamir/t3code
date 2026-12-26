import { assert, it } from "@effect/vitest";
import { ACCESS_TOKEN_PREFIX } from "@t3tools/contracts/forkCredentialPrefixes";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerTestDatabase = SqlitePersistence.layerMemory;

const layerTestStores = Layer.merge(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provide(layerTestDatabase));

const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);

const layerTest = Layer.mergeAll(
  layerTestEventSink,
  IdAllocator.layer,
  CommandOutputHub.layer.pipe(Layer.provide(Layer.merge(layerTestEventSink, layerTestStores))),
).pipe(Layer.provide(NodeCrypto.layerSecureRandom));

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const CODEX_DRIVER = ProviderDriverKind.make("codex");

const ITEM_ID = TurnItemId.make("turn-item:command");

const seedThread = Effect.gen(function* () {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const projectId = yield* idAllocator.allocate.project({ fixtureName: "command-output" });
  const threadId = yield* idAllocator.allocate.thread({ fixtureName: "command-output", projectId });
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Command output",
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    branchPullRequest: null,
    activeOrderKey: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      },
    ],
  });
  return threadId;
});

const writeCommandItem = (
  threadId: ThreadId,
  fields: Pick<
    Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
    "status" | "output" | "exitCode"
  > & {
    readonly driver?: ProviderDriverKind;
    readonly startedAt?: DateTime.Utc;
  },
) =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const { driver = CODEX_DRIVER, startedAt = yield* DateTime.now, ...itemFields } = fields;
    const settled = fields.status !== "running";
    const item: OrchestrationV2TurnItem = {
      id: ITEM_ID,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: { driver, nativeId: "tool-1", strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      title: null,
      startedAt,
      completedAt: settled ? startedAt : null,
      updatedAt: startedAt,
      type: "command_execution",
      input: "yes | head -n 1000000",
      ...itemFields,
    };
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "turn-item.updated",
          threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: startedAt,
          payload: item,
        },
      ],
    });
    return item;
  });

const subscribeFrames = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const frames = yield* Queue.unbounded<OrchestrationV2CommandOutputFrame | "ended">();
    yield* hub.subscribe({ threadId, itemId: ITEM_ID }).pipe(
      Stream.runForEach((frame) => Queue.offer(frames, frame)),
      Effect.andThen(Queue.offer(frames, "ended")),
      Effect.forkScoped,
    );
    return frames;
  });

const takeFrame = (frames: Queue.Queue<OrchestrationV2CommandOutputFrame | "ended">) =>
  Queue.take(frames).pipe(
    Effect.filterOrElse(
      (frame) => !(frame === "ended"),
      (_frame) => Effect.die("command output stream ended early"),
    ),
  );

const layer = it.layer(layerTest);

layer("CommandOutputHub", (it) => {
  it.effect("a command interrupted without finish keeps the text held for masking", () =>
    Effect.gen(function* () {
      const hub = yield* CommandOutputHub.CommandOutputHub;
      const threadId = yield* seedThread;
      yield* writeCommandItem(threadId, { status: "running" });
      // A trailing "t" could start a credential prefix, so the hub holds it back.
      yield* hub.append({ threadId, itemId: ITEM_ID, chunk: "build output" });
      const frames = yield* subscribeFrames(threadId);
      yield* takeFrame(frames);
      yield* TestClock.adjust("1 second");
      yield* writeCommandItem(threadId, { status: "interrupted" });
      const final = yield* takeFrame(frames);
      assert.deepInclude(final, { kind: "replace", text: "build output", running: false });
    }),
  );

  it.effect("a tail rebuilt from a snapshot masks its credentials", () =>
    Effect.gen(function* () {
      const hub = yield* CommandOutputHub.CommandOutputHub;
      const threadId = yield* seedThread;
      yield* writeCommandItem(threadId, { status: "running" });
      const target = { threadId, itemId: ITEM_ID };
      yield* hub.append({
        ...target,
        chunk: "done\n",
        snapshot: () => `token ${ACCESS_TOKEN_PREFIX}abcdefgh12345678\ndone\n`,
      });
      const frames = yield* subscribeFrames(threadId);
      assert.equal((yield* takeFrame(frames)).text, `token ${ACCESS_TOKEN_PREFIX}REDACTED\ndone\n`);
    }),
  );
});
