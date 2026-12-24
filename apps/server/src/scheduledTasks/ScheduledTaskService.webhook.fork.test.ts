import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

type LaunchInput = ThreadLaunchService.ThreadLaunchInput;

const webhookTaskInput = (overrides: Record<string, unknown> = {}) =>
  decodeUpsertInput({
    id: "scheduled-task:hook",
    title: "Review PRs",
    prompt: "Review this PR: {{body.pull_request.url}}",
    enabled: true,
    schedule: { type: "webhook" },
    projectId: "project-webhook",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    ...overrides,
  });

const withService = <A, E>(
  body: (input: {
    readonly service: ScheduledTaskService.ScheduledTaskService["Service"];
    readonly launches: Queue.Queue<LaunchInput>;
    readonly sql: SqlClient.SqlClient;
    readonly secretsByRef: Map<string, string>;
  }) => Effect.Effect<A, E, never>,
  options: {
    readonly failLaunches?: { remaining: number };
    readonly gate?: Deferred.Deferred<void>;
    readonly sql?: SqlClient.SqlClient;
    readonly workers?: Map<string, Effect.Effect<void>>;
    readonly policy?: ManagedPolicyDocument;
    /** Fork: the relay and kitshn site origins that webhook URLs are built from. */
    readonly relayHookBaseUrl?: string;
    readonly kitshnSiteOrigin?: string;
  } = {},
) =>
  Effect.gen(function* () {
    const launches = yield* Queue.unbounded<LaunchInput>();
    const secretsByRef = new Map<string, string>();

    const serviceLayer = makeScheduledTaskServiceLayer({
      ...(options.sql === undefined ? {} : { sql: options.sql }),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.workers === undefined
        ? {}
        : {
            scheduler: {
              register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                Effect.gen(function* () {
                  const context = yield* Effect.context<R>();
                  options.workers!.set(
                    name,
                    work.pipe(Effect.provideContext(context), Effect.orDie),
                  );
                }),
            },
          }),
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
        launch: (input) =>
          Effect.suspend(() => {
            const threadId = ThreadId.make("thread-1");
            return Queue.offer(launches, input).pipe(
              Effect.andThen(options.gate ? Deferred.await(options.gate) : Effect.void),
              Effect.andThen(
                Effect.sync(() => {
                  if (options.failLaunches && options.failLaunches.remaining-- > 0)
                    throw new Error("injected start failure");
                }),
              ),
              Effect.as(makeStubLaunchResult(threadId, input, false)),
            );
          }),
      }),
      decorateSecretRequests: (real) => ({
        ...real,
        consume: ({ ref }) => {
          const value = secretsByRef.get(ref);
          secretsByRef.delete(ref);
          return value === undefined
            ? Effect.fail(new SecretRequestError({ reason: "ref_unavailable" }))
            : Effect.succeed(value);
        },
      }),
    });

    return yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      return yield* body({ service, launches, sql, secretsByRef });
    }).pipe(
      Effect.provide(
        Layer.fresh(
          serviceLayer.pipe(
            Layer.provide(
              Layer.succeed(
                ScheduledTaskService.ScheduledTaskWebhookOrigin,
                Effect.succeed({
                  relayHookBaseUrl: options.relayHookBaseUrl ?? null,
                  kitshnSiteOrigin: options.kitshnSiteOrigin ?? null,
                }),
              ),
            ),
          ),
        ),
      ),
    );
  });

it.effect("gives webhook tasks the relay URL first, else the kitshn site URL", () =>
  Effect.forEach(
    [true, false],
    (relay) =>
      withService(
        ({ service }) =>
          Effect.gen(function* () {
            const { task } = yield* service.upsert(yield* webhookTaskInput());
            const path = task.webhook!.path;
            const token = path.split("/").at(-1);
            assert.deepEqual(
              task.webhook,
              relay
                ? {
                    path,
                    url: `https://relay.example.com/v1/hooks/0123456789abcdef/scheduled-task%3Ahook/${token}`,
                    hasSecret: false,
                  }
                : {
                    path,
                    url: `https://t3-mac.example.com${path}`,
                    urlNeedsAccessToken: true,
                    hasSecret: false,
                  },
            );
          }),
        {
          kitshnSiteOrigin: "https://t3-mac.example.com",
          ...(relay
            ? { relayHookBaseUrl: "https://relay.example.com/v1/hooks/0123456789abcdef" }
            : {}),
        },
      ),
    { discard: true },
  ),
);
