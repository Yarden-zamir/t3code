import { assert, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { StorageCleanupReport } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import {
  lockedSettingProblem,
  previewStorageRetention,
  runStorageRetention,
} from "./storageRetentionOps.ts";

const report: StorageCleanupReport = {
  trigger: "manual",
  startedAt: "2026-12-21T00:00:00.000Z",
  finishedAt: "2026-12-21T00:00:01.000Z",
  entries: [],
  counts: { removed: 0, kept: 0, failed: 0 },
  omittedCount: 0,
  bytesFreed: 0,
};

const makeCleanup = (runs: Array<string>) =>
  StorageCleanup.StorageCleanup.of({
    runNow: Effect.sync(() => runs.push("configured")).pipe(Effect.as(report)),
    clearAllToolOutputs: Effect.sync(() => runs.push("clear-all")).pipe(Effect.as(report)),
    previewToolOutputRetention: (mode) =>
      Effect.succeed({
        mode,
        outputs: 1,
        estimatedBytes: 1_000,
        finishedRuns: 1,
        activeRuns: 0,
        alsoRuns: [],
      }),
    latestReport: Effect.succeed(null),
    reports: Stream.empty,
    drain: Effect.void,
  });

const policyWith = (settings: NonNullable<ManagedPolicyDocument["settings"]>) =>
  Layer.build(
    ManagedPolicy.layerTest({ schemaVersion: 1, organization: "Example Corp", settings }),
  ).pipe(
    Effect.map((context) => Context.get(context, ManagedPolicy.ManagedPolicy)),
    Effect.scoped,
  );

it.effect("a policy that locks clearing off refuses Clear all in the dry run and the run", () =>
  Effect.gen(function* () {
    const runs: Array<string> = [];
    const cleanup = makeCleanup(runs);
    const locked = yield* policyWith({ toolOutputClearAfterDays: { value: null, locked: true } });
    const preview = yield* previewStorageRetention(cleanup, locked, "clear-all");
    assert.include(preview.blockedReason, "Example Corp keeps tool output");
    // Settings words the refusal from these fields in the viewer's language.
    const blocked = { kind: "policy-keeps-tool-output", organization: "Example Corp" } as const;
    assert.deepStrictEqual(preview.blocked, blocked);
    const refused = yield* runStorageRetention(cleanup, locked, "clear-all").pipe(Effect.flip);
    assert.strictEqual(refused._tag, "StorageRetentionError");
    assert.deepStrictEqual(refused.blocked, blocked);
    // Delete now still runs under that policy.
    yield* runStorageRetention(cleanup, locked, "configured");
    assert.deepStrictEqual(runs, ["configured"]);
  }),
);

it.effect("an age the owner turned off, or one locked on, still allows Clear all", () =>
  Effect.gen(function* () {
    const runs: Array<string> = [];
    const cleanup = makeCleanup(runs);
    for (const policy of [
      undefined,
      yield* policyWith({ toolOutputClearAfterDays: { value: null, locked: false } }),
      yield* policyWith({ toolOutputClearAfterDays: { value: 180, locked: true } }),
    ]) {
      const preview = yield* previewStorageRetention(cleanup, policy, "clear-all");
      assert.isUndefined(preview.blockedReason);
      assert.isUndefined(preview.blocked);
      yield* runStorageRetention(cleanup, policy, "clear-all");
    }
    assert.deepStrictEqual(runs, ["clear-all", "clear-all", "clear-all"]);
  }),
);

it.effect("names a server setting that the policy locks", () =>
  Effect.gen(function* () {
    const policy = yield* policyWith({
      toolOutputClearAfterDays: { value: 180, locked: true },
      "storageCleanup.logsAfterDays": { value: 30, locked: true },
    });
    assert.include(lockedSettingProblem(policy, "toolOutputClearAfterDays"), "locked");
    assert.include(lockedSettingProblem(policy, "storageCleanup"), "locked");
    assert.isNull(lockedSettingProblem(policy, "toolOutputTruncateAfterDays"));
    assert.isNull(lockedSettingProblem(undefined, "toolOutputClearAfterDays"));
  }),
);
