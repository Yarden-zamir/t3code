import { assert, it } from "@effect/vitest";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

it.effect("gives webhook tasks the relay URL first, else the kitshn site URL", () =>
  Effect.forEach(
    [true, false],
    (relay) =>
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert(
          yield* decodeUpsertInput({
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
          }),
        );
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
      }).pipe(
        Effect.provide(
          Layer.fresh(
            makeScheduledTaskServiceLayer().pipe(
              Layer.provide(
                Layer.succeed(
                  ScheduledTaskService.ScheduledTaskWebhookOrigin,
                  Effect.succeed({
                    relayHookBaseUrl: relay
                      ? "https://relay.example.com/v1/hooks/0123456789abcdef"
                      : null,
                    kitshnSiteOrigin: "https://t3-mac.example.com",
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    { discard: true },
  ),
);
