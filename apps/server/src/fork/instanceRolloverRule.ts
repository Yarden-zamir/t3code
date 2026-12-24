/**
 * Fork: where a thread that hit a usage limit continues. The rule is pure: `InstanceRollover.ts`
 * reads the thread and the provider snapshots and asks it.
 */
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { UNKNOWN_RESET_HOLD_MS } from "@t3tools/contracts/forkInstanceRollover";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { latestRootProviderFailure, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

/** An instance without a reset time is tried again this long after the first such refusal. */
export const UNKNOWN_RESET_GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** A thread that nobody continued for this long after its reset stays where it is, as upstream. */
const OVERDUE_MS = 24 * 60 * 60 * 1000;
/** A usage report holds the present instance back less long than that, so one try always follows. */
const REPORT_HOLD_MS = 23 * 60 * 60 * 1000;

export type RolloverDecision =
  | { readonly type: "continue"; readonly instanceId: ProviderInstanceId }
  /** Every instance is full. `until` is the earliest time that can change it. */
  | { readonly type: "wait"; readonly until: number }
  | { readonly type: "nothing" };

const NOTHING: RolloverDecision = { type: "nothing" };

interface Refusal {
  readonly until: number;
  /** The provider's own reset time, or null when the hold stands in for it. */
  readonly resetAt: number | null;
  readonly endedAt: number;
}

/** Null when `run` did not end at a usage limit. A reset time in the past is no reset time. */
function refusalOf(
  run: OrchestrationV2Run,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): Refusal | null {
  const failure = latestRootProviderFailure(run, turnItems);
  if (failure?.class !== "usage_limit") return null;
  const endedAt = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
  const reported = Date.parse(failure.resetAt ?? "");
  const resetAt = reported > endedAt ? reported : null;
  return { until: resetAt ?? endedAt + UNKNOWN_RESET_HOLD_MS, resetAt, endedAt };
}

/**
 * The instances that refused this thread for `model`, by the last run of each that ended with an
 * answer. A completed run on an instance after its refusal lifts it.
 */
export function rolloverRefusals(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  model: string,
): ReadonlyMap<ProviderInstanceId, Refusal> {
  const latest = new Map<ProviderInstanceId, OrchestrationV2Run>();
  for (const run of runs) {
    if (run.modelSelection.model !== model) continue;
    if (run.status !== "completed" && refusalOf(run, turnItems) === null) continue;
    const previous = latest.get(run.providerInstanceId);
    if (previous === undefined || runRanAfter(run, previous)) {
      latest.set(run.providerInstanceId, run);
    }
  }
  const refusals = new Map<ProviderInstanceId, Refusal>();
  for (const [instanceId, run] of latest) {
    const refusal = refusalOf(run, turnItems);
    if (refusal !== null) refusals.set(instanceId, refusal);
  }
  return refusals;
}

/** The ids of the messages that continue a run, so a later look can tell them from a person's. */
export const ROLLOVER_MESSAGE_PREFIX = "instance-rollover:";

/**
 * When the runs that continued each other up to `run` first met a limit without a reset time, or
 * null. A person's own message or Resume starts a new count.
 */
export function firstUnknownRefusalAt(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): number | null {
  let first: number | null = null;
  let current: OrchestrationV2Run | undefined = run;
  while (current !== undefined) {
    const refusal = refusalOf(current, turnItems);
    if (refusal === null) break;
    if (refusal.resetAt === null) first = refusal.endedAt;
    const { ordinal }: OrchestrationV2Run = current;
    const sourceId: RunId | undefined = current.userMessageId.startsWith(ROLLOVER_MESSAGE_PREFIX)
      ? current.manualContinuationOfRunId
      : current.usageLimitContinuationOfRunId;
    current = runs.find((candidate) => candidate.id === sourceId && candidate.ordinal < ordinal);
  }
  return first;
}

/** When the usage report of `provider` leaves room for `model`; 0 when it does now. */
function reportedRoomAt(provider: ServerProvider | undefined, model: string, now: number) {
  const window = exhaustedUsageWindow(provider, now, model);
  if (window === undefined) return 0;
  const resetAt = Date.parse(window.resetsAt ?? "");
  if (Number.isFinite(resetAt)) return resetAt;
  const checkedAt = Date.parse(provider?.usageLimits?.checkedAt ?? "");
  return (Number.isFinite(checkedAt) ? checkedAt : now) + UNKNOWN_RESET_HOLD_MS;
}

/** Whether a thread that never ran on `provider` can continue there with `model`. */
const canTakeOver = (provider: ServerProvider | undefined, model: string) =>
  provider !== undefined &&
  provider.enabled &&
  provider.installed &&
  isProviderAvailable(provider) &&
  provider.auth.status === "authenticated" &&
  provider.models.some(
    (entry) =>
      entry.unavailableReason === undefined &&
      (entry.slug === model || entry.aliases?.includes(model) === true),
  );

/** The first instance of the group, in its order, with room for the model. */
export function decideRollover(input: {
  /** The instance ids of the group, in the order of preference. */
  readonly group: ReadonlyArray<ProviderInstanceId>;
  readonly present: ProviderInstanceId;
  readonly model: string;
  readonly refusals: ReadonlyMap<ProviderInstanceId, Refusal>;
  readonly firstUnknownRefusalAt: number | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isEnabled: (instanceId: ProviderInstanceId) => boolean;
  /** A person asked for this thread to resume at its reset, however late that is. */
  readonly armed: boolean;
  /** The end of the thread's last snooze, or 0. */
  readonly snoozedUntil: number;
  readonly now: number;
}): RolloverDecision {
  const { now, model, present, refusals } = input;
  const refusal = refusals.get(present);
  if (refusal === undefined || !input.group.includes(present)) return NOTHING;
  const giveUpAt = (input.firstUnknownRefusalAt ?? Infinity) + UNKNOWN_RESET_GIVE_UP_MS;
  const overdue =
    refusal.resetAt === null
      ? now >= giveUpAt
      : !input.armed && now >= Math.max(refusal.resetAt, input.snoozedUntil) + OVERDUE_MS;
  if (overdue) return NOTHING;
  let until = Infinity;
  for (const instanceId of input.group) {
    if (!input.isEnabled(instanceId)) continue;
    const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
    const refused = refusals.get(instanceId);
    let free = Math.max(reportedRoomAt(provider, model, now), refused?.until ?? 0);
    if (instanceId === present) free = Math.min(free, refusal.until + REPORT_HOLD_MS);
    else if (!canTakeOver(provider, model)) continue;
    if (
      refused?.resetAt === null &&
      refused.endedAt >= (input.firstUnknownRefusalAt ?? Infinity) &&
      refused.until >= giveUpAt
    )
      continue;
    if (free <= now) return { type: "continue", instanceId };
    until = Math.min(until, free);
  }
  return Number.isFinite(until) ? { type: "wait", until } : NOTHING;
}

/** The continuations of `run` that a restart cancelled before the provider got them. */
export const unsentContinuations = (
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
) =>
  runs.filter(
    (candidate) =>
      candidate.manualContinuationOfRunId === run.id &&
      candidate.status === "cancelled" &&
      candidate.startedAt === null,
  );

/** Whether the thread and its failed run may continue without a person. */
export function mayRollOver(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly unsent: ReadonlyArray<OrchestrationV2Run>;
  readonly hasPendingRequest: boolean;
}): boolean {
  const { thread, run } = input;
  return (
    run.status === "failed" &&
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    !input.hasPendingRequest &&
    // A person who picked another instance or model since then chose where the thread goes on. An
    // unsent continuation moved the thread too, and nobody chose that.
    [run, ...input.unsent].some(
      (candidate) => candidate.providerInstanceId === thread.modelSelection.instanceId,
    ) &&
    thread.modelSelection.model === run.modelSelection.model &&
    // Stop, and "resume at the reset" switched off, both leave the recovery off for this run.
    (thread.limitRecovery?.runId !== run.id || thread.limitRecovery.autoResume)
  );
}
