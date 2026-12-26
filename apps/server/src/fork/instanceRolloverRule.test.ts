import { describe, expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { accountFits } from "@t3tools/shared/forkAccounts";
import * as DateTime from "effect/DateTime";

import {
  FIRST,
  instanceSnapshot,
  MODEL,
  SECOND,
  THIRD,
} from "../../testkit/InstanceRolloverKit.ts";
import {
  continuedRuns,
  refusalsByRun,
  ROLLOVER_MESSAGE_PREFIX,
  switchTarget,
  UNKNOWN_RESET_WATCH_MS,
  watchedUntil,
} from "./instanceRolloverRule.ts";

const HOUR = 60 * 60_000;
const NOW = 100 * HOUR;
const at = (ms: number) => DateTime.makeUnsafe(ms);
const iso = (ms: number) => DateTime.formatIso(at(ms));

interface RunSpec {
  readonly on: ProviderInstanceId;
  readonly endedAt: number;
  /** Absent for a completed run, null for a refusal without a reset time. */
  readonly resetAt?: number | null;
  readonly model?: string;
  readonly by?: "person" | "rollover" | "upstream";
}

/** Each run continues the one before it. */
function history(specs: ReadonlyArray<RunSpec>) {
  const threadId = ThreadId.make("thread");
  const runs = specs.map((spec, index): OrchestrationV2Run => {
    const source = index === 0 ? undefined : RunId.make(`run:${index - 1}`);
    return {
      id: RunId.make(`run:${index}`),
      threadId,
      ordinal: index,
      providerInstanceId: spec.on,
      modelSelection: { instanceId: spec.on, model: spec.model ?? MODEL },
      providerThreadId: null,
      userMessageId: MessageId.make(
        `${spec.by === "rollover" ? ROLLOVER_MESSAGE_PREFIX : "message:"}${index}`,
      ),
      rootNodeId: null,
      activeAttemptId: null,
      status: spec.resetAt === undefined ? "completed" : "failed",
      requestedAt: at(spec.endedAt - 1),
      startedAt: at(spec.endedAt - 1),
      completedAt: at(spec.endedAt),
      checkpointId: null,
      contextHandoffId: null,
      ...(source === undefined
        ? {}
        : spec.by === "upstream"
          ? { usageLimitContinuationOfRunId: source }
          : { manualContinuationOfRunId: source }),
    };
  });
  const items = specs.flatMap((spec, index): ReadonlyArray<OrchestrationV2TurnItem> =>
    spec.resetAt === undefined
      ? []
      : [
          {
            id: TurnItemId.make(`item:${index}`),
            threadId,
            runId: RunId.make(`run:${index}`),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: index,
            status: "failed",
            title: null,
            startedAt: at(spec.endedAt),
            completedAt: at(spec.endedAt),
            updatedAt: at(spec.endedAt),
            type: "error",
            failure: {
              class: "usage_limit",
              message: "Usage limit reached",
              code: null,
              retryable: false,
              ...(spec.resetAt === null ? {} : { resetAt: iso(spec.resetAt) }),
            },
          },
        ],
  );
  return { runs, run: runs.at(-1)!, refusals: refusalsByRun(runs, items) };
}

const full = (id: string, resetsAt: number) =>
  ({
    usageLimits: {
      checkedAt: iso(NOW - HOUR),
      windows: [{ id, kind: "weekly", label: id, usedPercent: 100, resetsAt: iso(resetsAt) }],
    },
  }) satisfies Partial<ServerProvider>;
const opus = {
  models: [{ slug: "claude-opus-5", name: "Opus", isCustom: false, capabilities: null }],
};

const REFUSED: RunSpec = { on: FIRST, endedAt: NOW - HOUR, resetAt: NOW + 4 * HOUR };
const target = (input: {
  readonly runs?: ReadonlyArray<RunSpec>;
  readonly second?: Partial<ServerProvider>;
  readonly third?: Partial<ServerProvider>;
  readonly disabled?: ReadonlyArray<string>;
}) =>
  switchTarget({
    ...history(input.runs ?? [REFUSED]),
    fits: accountFits(
      {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: Object.fromEntries(
            [FIRST, SECOND, THIRD].map((id) => [
              id,
              {
                driver: ProviderDriverKind.make("claudeAgent"),
                enabled: !(input.disabled ?? []).includes(id),
              },
            ]),
          ),
        },
        providers: [
          instanceSnapshot(FIRST),
          instanceSnapshot(SECOND, input.second),
          instanceSnapshot(THIRD, input.third),
        ],
        projectId: null,
        cwd: null,
        selection: { model: input.runs?.at(-1)?.model ?? MODEL },
        now: NOW,
      },
      [FIRST, SECOND, THIRD],
    ),
    now: NOW,
  });

describe("instance rollover rule", () => {
  it.each([
    ["the first of the others with room", {}, SECOND],
    ["not a disabled one", { disabled: [SECOND] }, THIRD],
    ["not a signed-out one", { second: { auth: { status: "unauthenticated" } } }, THIRD],
    ["not one of unknown sign-in", { second: { auth: { status: "unknown" } } }, THIRD],
    ["not one without the model", { second: { models: [] } }, THIRD],
    ["not a full one", { second: full("five_hour", NOW + HOUR) }, THIRD],
    ["one whose full window has reset", { second: full("five_hour", NOW - 1) }, SECOND],
    [
      "not one that refused this thread, whatever its report says",
      { runs: [{ on: SECOND, endedAt: NOW - 2 * HOUR, resetAt: null }, REFUSED] },
      THIRD,
    ],
    [
      "one that refused this thread more than five hours ago without a reset",
      { runs: [{ on: SECOND, endedAt: NOW - 5 * HOUR, resetAt: null }, REFUSED] },
      SECOND,
    ],
    [
      "one that answered this thread after it had refused it",
      {
        runs: [
          { on: SECOND, endedAt: NOW - 3 * HOUR, resetAt: NOW + HOUR },
          { on: SECOND, endedAt: NOW - 2 * HOUR },
          REFUSED,
        ],
      },
      SECOND,
    ],
    [
      "one whose limit is for another model",
      {
        runs: [{ ...REFUSED, model: "claude-opus-5" }],
        second: { ...opus, ...full("seven_day_sonnet", NOW + HOUR) },
      },
      SECOND,
    ],
    [
      "not one whose limit is for this model",
      {
        runs: [{ ...REFUSED, model: "claude-opus-5" }],
        second: { ...opus, ...full("seven_day_opus", NOW + HOUR) },
        third: opus,
      },
      THIRD,
    ],
    ["never its own instance", { disabled: [SECOND, THIRD] }, undefined],
  ] as const)("switches to %s", (_name, input, expected) => {
    expect(target(input)).toBe(expected);
  });

  const first: RunSpec = { on: FIRST, endedAt: NOW, resetAt: null };
  const next = (by: RunSpec["by"], resetAt: number | null = null): RunSpec => ({
    on: SECOND,
    endedAt: NOW + HOUR,
    resetAt,
    ...(by === undefined ? {} : { by }),
  });
  it.each([
    ["the reset of the present instance", [first, next("rollover", NOW + 9 * HOUR)], 9 * HOUR],
    ["a day after a refusal without a reset", [first], UNKNOWN_RESET_WATCH_MS],
    [
      "a day after it when the reset had passed",
      [{ ...first, resetAt: NOW - 1 }],
      UNKNOWN_RESET_WATCH_MS,
    ],
    ["a day after the first of a chain", [first, next("rollover")], UNKNOWN_RESET_WATCH_MS],
    [
      "a day after the first of a chain that named a reset",
      [{ ...first, resetAt: NOW + 5 * HOUR }, next("rollover")],
      UNKNOWN_RESET_WATCH_MS,
    ],
    ["the same through upstream's retry", [first, next("upstream")], UNKNOWN_RESET_WATCH_MS],
    ["a day after a person's own Resume", [first, next("person")], HOUR + UNKNOWN_RESET_WATCH_MS],
  ] as const)("looks until %s", (_name, specs, expected) => {
    const { run, runs, refusals } = history(specs);
    expect(watchedUntil(continuedRuns(run, runs), refusals)).toBe(NOW + expected);
  });
});
