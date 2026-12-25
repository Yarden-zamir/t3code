/**
 * Fork: whether a thread that hit a usage limit switches to another instance of its group. The rule
 * is pure: `InstanceRollover.ts` reads the thread and the provider snapshots and asks it. Waiting
 * for the reset stays with upstream's own usage-limit recovery.
 */
import type { RunId } from "@t3tools/contracts/baseSchemas";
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
const UNKNOWN_RESET_HOLD_MS = 5 * 60 * 60 * 1000;
/** Without a reset time, another instance is looked for this long after the first such refusal. */
export const UNKNOWN_RESET_WATCH_MS = 24 * 60 * 60 * 1000;

interface Refusal {
  readonly until: number;
  /** The provider's own reset time, or null when the hold stands in for it. */
  readonly resetAt: number | null;
  readonly endedAt: number;
}

/** Null when `run` did not end at a usage limit. A reset time in the past is no reset time. */
export function refusalOf(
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

/** The refusals of `runs`, reading each failure once. */
export function refusalsByRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): ReadonlyMap<RunId, Refusal> {
  const items = Map.groupBy(turnItems, (item) => item.runId);
  return new Map(
    runs.flatMap((run) => {
      const refusal = refusalOf(run, items.get(run.id) ?? []);
      return refusal === null ? [] : [[run.id, refusal] as const];
    }),
  );
}

/** The ids of the messages that switch a thread, so a later look can tell them from a person's. */
export const ROLLOVER_MESSAGE_PREFIX = "instance-rollover:";

/** `run`, the run it continues, and so on. */
export function continuedRuns(
  run: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> {
  const byId = new Map(runs.map((candidate) => [candidate.id, candidate]));
  const chain = [run];
  for (;;) {
    const last = chain.at(-1)!;
    const sourceId =
      last.manualContinuationOfRunId ??
      last.usageLimitContinuationOfRunId ??
      last.restartContinuationOfRunId;
    const source = sourceId === undefined ? undefined : byId.get(sourceId);
    if (source === undefined || source.ordinal >= last.ordinal) return chain;
    chain.push(source);
  }
}

/**
 * Until when the rule looks for another instance: the reset of the present one, or a day after the
 * first refusal without a reset time. A person's own Resume starts a new count.
 */
export function watchedUntil(
  chain: ReadonlyArray<OrchestrationV2Run>,
  refusals: ReadonlyMap<RunId, Refusal>,
): number {
  const present = refusals.get(chain[0]!.id);
  if (present === undefined) return 0;
  if (present.resetAt !== null) return present.resetAt;
  let first = present.endedAt;
  for (const run of chain) {
    const refusal = refusals.get(run.id);
    if (refusal === undefined) break;
    if (refusal.resetAt === null) first = refusal.endedAt;
    const automatic =
      run.userMessageId.startsWith(ROLLOVER_MESSAGE_PREFIX) ||
      run.usageLimitContinuationOfRunId !== undefined;
    if (!automatic) break;
  }
  return first + UNKNOWN_RESET_WATCH_MS;
}

/** Whether `provider` can run `model` now, by its own report. */
function hasRoom(provider: ServerProvider | undefined, model: string, now: number): boolean {
  return (
    provider !== undefined &&
    provider.enabled &&
    provider.installed &&
    isProviderAvailable(provider) &&
    provider.auth.status === "authenticated" &&
    provider.models.some(
      (entry) =>
        entry.unavailableReason === undefined &&
        (entry.slug === model || entry.aliases?.includes(model) === true),
    ) &&
    exhaustedUsageWindow(provider, now, model) === undefined
  );
}

/**
 * The first other instance of the group, in its order, with room for the model of `run`. An
 * instance whose last answer to this thread was a refusal stays out until its reset.
 */
export function switchTarget(input: {
  /** The instance ids of the group, in the order of preference. */
  readonly group: ReadonlyArray<ProviderInstanceId>;
  readonly run: OrchestrationV2Run;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly refusals: ReadonlyMap<RunId, Refusal>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isEnabled: (instanceId: ProviderInstanceId) => boolean;
  readonly now: number;
}): ProviderInstanceId | undefined {
  const { now, refusals } = input;
  const { model } = input.run.modelSelection;
  const answered = new Map<ProviderInstanceId, OrchestrationV2Run>();
  for (const run of input.runs) {
    if (run.modelSelection.model !== model) continue;
    if (run.status !== "completed" && !refusals.has(run.id)) continue;
    const previous = answered.get(run.providerInstanceId);
    if (previous === undefined || runRanAfter(run, previous)) {
      answered.set(run.providerInstanceId, run);
    }
  }
  return input.group.find((instanceId) => {
    const last = answered.get(instanceId);
    return (
      instanceId !== input.run.providerInstanceId &&
      input.isEnabled(instanceId) &&
      (last === undefined || (refusals.get(last.id)?.until ?? 0) <= now) &&
      hasRoom(
        input.providers.find((provider) => provider.instanceId === instanceId),
        model,
        now,
      )
    );
  });
}

/** The runs that resumed `run`. A restart cancels one as `unsent` before the provider got it. */
export function continuationsOf(run: OrchestrationV2Run, runs: ReadonlyArray<OrchestrationV2Run>) {
  const all = runs.filter((candidate) => candidate.manualContinuationOfRunId === run.id);
  const isUnsent = ({ status, startedAt }: OrchestrationV2Run) =>
    status === "cancelled" && startedAt === null;
  return { unsent: all.filter(isUnsent), exists: !all.every(isUnsent) };
}

/** Whether what a person did to the thread leaves a switch open. */
export function mayRollOver(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly unsent: ReadonlyArray<OrchestrationV2Run>;
  readonly now: number;
}): boolean {
  const { thread, run } = input;
  const recovery = thread.limitRecovery?.runId === run.id ? thread.limitRecovery : null;
  // `limitRecoveryCommand` arms and snoozes with this id. Any later choice replaces it.
  const limitSnoozes =
    recovery?.snooze === true && recovery.requestId?.startsWith("limit-arm:") === true;
  return (
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    // A person who picked another instance or model since then chose where the thread goes on. An
    // unsent continuation moved the thread too, and nobody chose that.
    [run, ...input.unsent].some(
      (candidate) => candidate.providerInstanceId === thread.modelSelection.instanceId,
    ) &&
    thread.modelSelection.model === run.modelSelection.model &&
    // Upstream also stores a snooze without auto-resume, which nobody cancelled.
    (recovery === null || recovery.autoResume || limitSnoozes) &&
    (thread.snoozedUntil == null ||
      limitSnoozes ||
      DateTime.toEpochMillis(thread.snoozedUntil) <= input.now)
  );
}
