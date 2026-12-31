/**
 * Fork: Up next as the thread list of a phone. What wants the user is on top, in the order of the
 * round, and the others are in shelves below, as `groupOutsideUpNext` sorts them on the desktop.
 */
import { mSource } from "gt-i18n";

import {
  buildThreadListRowItems,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  resolveThreadListRowStatus,
  resolveThreadListWokeAt,
  type ThreadListItem,
  type ThreadListLayout,
  type ThreadListPendingTask,
  type ThreadListRowItem,
} from "../state/threadList.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { formatCompactRelativeElapsed, relativeTimeElapsedMs } from "../relativeTime.ts";
import { resolveThreadActivityTimestamp } from "../state/threadSort.ts";
import { groupOutsideUpNext, upNextThreadKey } from "./upNext.ts";

export interface UpNextListLayout extends ThreadListLayout {
  readonly upNext: {
    /** How many rows are above the shelves. */
    readonly count: number;
    /** The idle threads that are not in the list, closed or open. */
    readonly quietCount: number;
    /** The threads that wait for other work. They come after the working ones. */
    readonly waitingCount: number;
    /** Where the first of them is, or would be, among the items. */
    readonly waitingIndex: number;
    readonly quietExpanded: boolean;
    readonly waitingExpanded: boolean;
    /** Read and unread mean nothing: a thread waits until the user decides. */
    readonly ignoresRead: boolean;
  };
}

/** The header of a shelf that only Up next has. The other shelves have rows upstream. */
export interface UpNextShelfRow {
  readonly type: "list-quiet-shelf" | "list-waiting-shelf";
  readonly key: string;
  readonly count: number;
  readonly expanded: boolean;
}

export function buildUpNextListLayout(
  input: Pick<
    Parameters<typeof deriveThreadListShelves<EnvironmentThreadShell>>[0],
    "isListedSettled" | "unloadedSettledCount"
  > & {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly environmentId: EnvironmentThreadShell["environmentId"] | null;
    readonly projectRefs?: ReadonlyArray<{
      readonly environmentId: string;
      readonly projectId: string;
    }> | null;
    readonly settledLimit?: number;
    readonly now: string;
    readonly workingShelfExpanded?: boolean;
    readonly snoozedShelfExpanded?: boolean;
    readonly settledShelfExpanded?: boolean;
    readonly selectedThreadKey?: string | null;
  },
  upNext: {
    /** The keys of the round from top to bottom. */
    readonly order: ReadonlyArray<string>;
    readonly quietExpanded: boolean;
    readonly waitingExpanded: boolean;
    readonly ignoresRead: boolean;
  },
): UpNextListLayout {
  const { now } = input;
  const openKey = input.selectedThreadKey ?? null;
  const listed = filterVisibleThreadListThreads(input.threads, {
    environmentId: input.environmentId,
    scopedProjectKeys: input.projectRefs
      ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
      : null,
  });
  const byKey = new Map(listed.map((thread) => [upNextThreadKey(thread), thread]));
  const queue = upNext.order.flatMap((key) => byKey.get(key) ?? []);
  const inQueue = new Set(queue);
  const groups = groupOutsideUpNext(
    listed.filter((thread) => !inQueue.has(thread)),
    now,
  );
  const shelves = deriveThreadListShelves({
    workingThreads: groups.working,
    snoozedThreads: groups.snoozed,
    settledThreads: groups.settled,
    workingShelfExpanded: input.workingShelfExpanded === true,
    snoozedShelfExpanded: input.snoozedShelfExpanded === true,
    settledShelfExpanded: input.settledShelfExpanded !== false,
    workingRouteThreadKey: openKey,
    parkedRouteThreadKey: openKey,
    settledLimit: input.settledLimit ?? Number.POSITIVE_INFINITY,
    isListedSettled: input.isListedSettled,
    unloadedSettledCount: input.unloadedSettledCount,
  });
  // A closed shelf still shows the open thread, like the shelves upstream.
  const shown = (threads: ReadonlyArray<EnvironmentThreadShell>, isExpanded: boolean) =>
    isExpanded ? threads : threads.filter((thread) => upNextThreadKey(thread) === openKey);

  const items: ThreadListItem[] = [];
  const push = (
    threads: ReadonlyArray<EnvironmentThreadShell>,
    shape: Pick<ThreadListItem, "variant" | "snoozed">,
  ) => {
    for (const thread of threads) {
      const isCard = shape.variant === "card";
      items.push({
        thread,
        ...shape,
        pinned: isCard && thread.pinnedAt != null,
        wokeAt: isCard ? resolveThreadListWokeAt(thread, { now }) : null,
        isLast: false,
      });
    }
  };
  const card = { variant: "card", snoozed: false } as const;
  const headerIndex = (count: number) => (count > 0 ? items.length : null);
  push(queue, card);
  push(shown(groups.quiet, upNext.quietExpanded), card);
  const workingShelfHeaderIndex = headerIndex(shelves.workingCount);
  push(shelves.visibleWorkingThreads, card);
  const waitingIndex = items.length;
  push(shown(groups.waiting, upNext.waitingExpanded), card);
  const snoozedShelfHeaderIndex = headerIndex(shelves.snoozedCount);
  push(shelves.visibleSnoozedThreads, { variant: "slim", snoozed: true });
  const settledShelfHeaderIndex = headerIndex(shelves.settledCount);
  push(shelves.renderedSettledThreads, { variant: "slim", snoozed: false });
  const last = items.at(-1);
  if (last) items[items.length - 1] = { ...last, isLast: true };
  return {
    items,
    hiddenSettledCount: shelves.hiddenSettledCount,
    listedSettledThreads: shelves.listedSettledThreads,
    workingCount: shelves.workingCount,
    workingShelfHeaderIndex,
    snoozedCount: shelves.snoozedCount,
    snoozedShelfHeaderIndex,
    settledCount: shelves.settledCount,
    settledShelfHeaderIndex,
    nextSnoozeWakeAt: null,
    contentOnlyThreadKeys: new Set(),
    upNext: {
      count: queue.length,
      quietCount: groups.quiet.length,
      waitingCount: groups.waiting.length,
      waitingIndex,
      quietExpanded: upNext.quietExpanded,
      waitingExpanded: upNext.waitingExpanded,
      ignoresRead: upNext.ignoresRead,
    },
  };
}

/** The rows of the list. A layout without Up next gives the ones of `buildThreadListRowItems`. */
export function buildUpNextListRows<P extends ThreadListPendingTask>(
  layout: ThreadListLayout | UpNextListLayout,
  input: Parameters<typeof buildThreadListRowItems<P>>[0],
): ReadonlyArray<ThreadListRowItem<P> | UpNextShelfRow> {
  if (!("upNext" in layout)) return buildThreadListRowItems(input);
  const { upNext } = layout;
  const resolve = input.resolve ?? mSource;
  // The rules make this order, so no row can move in it.
  const { moveAvailability: _, ...rest } = input;
  const rows = buildThreadListRowItems({ ...rest, resolve }).map((row) => {
    // Upstream leaves the time to the Done label, which a list without read and unread has not.
    if (!upNext.ignoresRead || row.type !== "list-thread" || row.timeLabel !== "") return row;
    const { thread, variant, wokeAt } = row.item;
    if (variant !== "card" || wokeAt !== null || resolveThreadListRowStatus(thread) !== "ready")
      return row;
    const at = Date.parse(resolveThreadActivityTimestamp(thread) ?? thread.createdAt);
    const elapsedMs = relativeTimeElapsedMs(at);
    return elapsedMs === null
      ? row
      : { ...row, timeLabel: formatCompactRelativeElapsed(elapsedMs, resolve) };
  });
  const firstRow = input.pendingTasks.length;
  const hasWorkingHeader = layout.workingShelfHeaderIndex !== null;
  const shelves = [
    {
      at: firstRow + upNext.waitingIndex + (hasWorkingHeader ? 1 : 0),
      type: "list-waiting-shelf",
      count: upNext.waitingCount,
      expanded: upNext.waitingExpanded,
    },
    {
      at: firstRow + upNext.count,
      type: "list-quiet-shelf",
      count: upNext.quietCount,
      expanded: upNext.quietExpanded,
    },
  ] as const;
  // From the last one up, so that each place still counts.
  return shelves.reduce<ReadonlyArray<ThreadListRowItem<P> | UpNextShelfRow>>(
    (list, { at, ...shelf }) => {
      if (shelf.count === 0) return list;
      const before = list.slice(0, at);
      const last = before.at(-1);
      if (last?.type === "list-thread" || last?.type === "list-pending")
        before[before.length - 1] = { ...last, showTrailingDivider: false };
      return [...before, { ...shelf, key: shelf.type }, ...list.slice(at)];
    },
    rows,
  );
}
