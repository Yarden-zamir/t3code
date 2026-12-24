/**
 * Fork: where a thread that hit a usage limit continues. The rule is pure: `InstanceRollover.ts`
 * reads the thread and the provider snapshots and asks it.
 */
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

/**
 * How long an instance counts as full when it named no reset time. Five hours is the shortest
 * plan window of the providers, so an earlier try would meet the same limit.
 */
export const UNKNOWN_RESET_HOLD_MS = 5 * 60 * 60 * 1000;
/** A limit without a reset time is given up after this time, as scheduled tasks do. */
export const UNKNOWN_RESET_GIVE_UP_MS = 24 * 60 * 60 * 1000;

export type RolloverDecision =
  | { readonly type: "switch"; readonly instanceId: ProviderInstanceId }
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
    const limited = latestRootProviderFailure(run, turnItems)?.class === "usage_limit";
    if (run.status !== "completed" && !limited) continue;
    const previous = latest.get(run.providerInstanceId);
    if (previous === undefined || runRanAfter(run, previous)) {
      latest.set(run.providerInstanceId, run);
    }
  }
  const refusals = new Map<ProviderInstanceId, Refusal>();
  for (const [instanceId, run] of latest) {
    const failure = latestRootProviderFailure(run, turnItems);
    if (failure === null) continue;
    const endedAt = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
    const reported = Date.parse(failure.resetAt ?? "");
    const resetAt = reported > endedAt ? reported : null;
    refusals.set(instanceId, {
      until: resetAt ?? endedAt + UNKNOWN_RESET_HOLD_MS,
      resetAt,
      endedAt,
    });
  }
  return refusals;
}

/** When `provider` can run `model`: 0 for now, a later time while it is full, undefined for never. */
function roomAt(provider: ServerProvider | undefined, model: string, now: number) {
  if (
    provider === undefined ||
    !provider.enabled ||
    !provider.installed ||
    !isProviderAvailable(provider) ||
    provider.auth.status !== "authenticated" ||
    !provider.models.some(
      (entry) =>
        entry.unavailableReason === undefined &&
        (entry.slug === model || entry.aliases?.includes(model) === true),
    )
  )
    return undefined;
  const window = exhaustedUsageWindow(provider, now, model);
  if (window === undefined) return 0;
  const resetAt = Date.parse(window.resetsAt ?? "");
  if (Number.isFinite(resetAt)) return resetAt;
  const checkedAt = Date.parse(provider.usageLimits?.checkedAt ?? "");
  return (Number.isFinite(checkedAt) ? checkedAt : now) + UNKNOWN_RESET_HOLD_MS;
}

/**
 * The first instance of the group, in its order, with room for the model. The present instance is
 * never the answer: upstream's own recovery continues a thread there at its reset.
 */
export function decideRollover(input: {
  /** The instance ids of the group, in the order of preference. */
  readonly group: ReadonlyArray<ProviderInstanceId>;
  readonly present: ProviderInstanceId;
  readonly model: string;
  readonly refusals: ReadonlyMap<ProviderInstanceId, Refusal>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isEnabled: (instanceId: ProviderInstanceId) => boolean;
  readonly now: number;
}): RolloverDecision {
  const { now, model, present, refusals } = input;
  const refusal = refusals.get(present);
  if (refusal === undefined || !input.group.includes(present)) return NOTHING;
  if (now >= (refusal.resetAt ?? refusal.endedAt + UNKNOWN_RESET_GIVE_UP_MS)) return NOTHING;
  let until = refusal.resetAt ?? Infinity;
  for (const instanceId of input.group) {
    if (instanceId === present || !input.isEnabled(instanceId)) continue;
    const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
    const room = roomAt(provider, model, now);
    if (room === undefined) continue;
    const free = Math.max(room, refusals.get(instanceId)?.until ?? 0);
    if (free <= now) return { type: "switch", instanceId };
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
  const recovery = thread.limitRecovery?.runId === run.id ? thread.limitRecovery : null;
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
    (recovery === null || recovery.autoResume || recovery.snooze === true)
  );
}

/** The end of a snooze that a person set, or null. A snooze until the reset is the limit's own. */
export function rolloverSnoozeEnd(thread: OrchestrationV2AppThread, now: number): number | null {
  if (thread.snoozedUntil == null) return null;
  const until = DateTime.toEpochMillis(thread.snoozedUntil);
  const recovery = thread.limitRecovery;
  const ownedByLimit = recovery?.snooze === true && Date.parse(recovery.resetAt) === until;
  return until <= now || ownedByLimit ? null : until;
}
