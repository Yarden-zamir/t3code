import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

import { makeThread, threadCreatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../../testkit/PersistenceLayers.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import { endIdentityOfClosedThreads } from "./endThreadIdentity.ts";

const layerRegistry = Layer.effect(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.__testing.make(),
).pipe(
  Layer.provide(
    Layer.succeed(
      HttpServer.HttpServer,
      HttpServer.HttpServer.of({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
        serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
      }),
    ),
  ),
  Layer.provide(
    Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
  ),
);

it.effect(
  "ends the identity of a closed thread without provider sessions, not of a restored one",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const now = yield* DateTime.now;
      const issue = Effect.fn("test.issue")(function* (name: string) {
        const thread = makeThread(ThreadId.make(name), now);
        yield* sink.write({ events: [threadCreatedEvent(`created:${name}`, thread)] });
        const { config } = yield* registry.issue({
          threadId: thread.id,
          providerInstanceId: ProviderInstanceId.make("codex"),
        });
        return { thread, token: config.authorizationHeader.slice("Bearer ".length) };
      });
      const event = (
        type: "thread.archived" | "thread.unarchived" | "thread.deleted",
        thread: OrchestrationV2AppThread,
      ) => ({
        id: EventId.make(`${type}:${thread.id}`),
        type,
        threadId: thread.id,
        occurredAt: now,
        payload: thread,
      });
      const archived = yield* issue("archived");
      const restored = yield* issue("restored");
      const deleted = yield* issue("deleted");

      const revoked = yield* Queue.unbounded<string>();
      const afterSequence = yield* sink.latestSequence();
      yield* endIdentityOfClosedThreads(
        sink.stream({ afterSequence }).pipe(Stream.map((stored) => stored.event)),
      ).pipe(
        Effect.provideService(McpSessionRegistry.McpSessionRegistry, {
          ...registry,
          revokeThread: (threadId, next) =>
            registry
              .revokeThread(threadId, next)
              .pipe(Effect.andThen(Queue.offer(revoked, threadId)), Effect.asVoid),
        }),
        Effect.forkScoped,
      );
      yield* sink.write({
        events: [
          event("thread.archived", { ...archived.thread, archivedAt: now }),
          event("thread.archived", { ...restored.thread, archivedAt: now }),
          event("thread.unarchived", restored.thread),
          event("thread.deleted", { ...deleted.thread, deletedAt: now }),
        ],
      });

      expect(yield* Queue.take(revoked)).toBe("archived");
      expect(yield* Queue.take(revoked)).toBe("deleted");
      expect(yield* registry.resolve(archived.token)).toBeUndefined();
      expect(yield* registry.resolve(deleted.token)).toBeUndefined();
      expect(yield* registry.resolve(restored.token)).toBeDefined();
    }).pipe(
      Effect.provide(
        Layer.merge(makePersistenceLayers().layerAll, layerRegistry).pipe(
          Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);
