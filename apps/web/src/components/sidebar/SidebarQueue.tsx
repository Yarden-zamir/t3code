/**
 * Fork: the thread list of the sidebar while Up next is on. What wants the user is on top and
 * stands still, and the other threads are in folds below. Each tab is a page, and a swipe slides
 * to the next one. The rows are the ones of the sidebar.
 */
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type SensorDescriptor,
  type SensorOptions,
} from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { groupOutsideUpNext, upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import { fromCursor } from "@t3tools/client-runtime/fork/upNextRound";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import {
  cloneElement,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { flushSync } from "react-dom";

import { useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { loadAllSettledThreads } from "../../state/allSettledThreads";
import type { SidebarThreadSummary } from "../../types";
import { useNextKeyLabel } from "../../upNext/upNextParts";
import { IgnoresRead, useIgnoresRead } from "../../upNext/ignoresRead";
import {
  beforeUpNextInput,
  moveInUpNext,
  type UpNextSnapshot,
  upNextThread,
  useUpNextStore,
} from "../../upNext/upNextStore";
import type { SidebarSection } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { toastManager } from "../ui/toast";
import { type BulkThreadAction, useBulkThreadMenu } from "./bulkThreadMenu";
import { sidebarPager } from "./swipePager";
import { useSidebarOutlines } from "./SidebarThreadGroup";
import type { SidebarTabsState } from "./useSidebarTabs";

/** A page beside the open one has this many rows: enough for the slide. */
const PREVIEW_COUNT = 12;
const AUTO_SCROLL = { threshold: { x: 0, y: 0.1 } };

interface QueueProps {
  readonly tabs: SidebarTabsState;
  readonly renderRow: (
    thread: SidebarThreadSummary,
    section: SidebarSection,
  ) => ReactElement<{ readonly navigationParent?: string | undefined }>;
  readonly drafts: ReactNode;
  /** The sensor of the sidebar: it also drops threads on a tab and in the chat. */
  readonly sensors: SensorDescriptor<SensorOptions>[];
  readonly onDragStart: (threadKey: string) => void;
  /** The settled threads of the open tab, which the sidebar loads in parts. */
  readonly settled: {
    readonly rows: ReadonlyArray<SidebarThreadSummary>;
    readonly count: number;
  };
  readonly more: {
    readonly hiddenSettledCount: number;
    readonly showMoreSettled: () => void;
    readonly olderSettledShelf: {
      readonly loading: boolean;
      readonly retry: () => void;
      /** The machines that the filters of the sidebar show. */
      readonly environments: ReadonlyMap<EnvironmentId, unknown>;
    };
    readonly olderSettledFailed: boolean;
  };
}

/** Whether the queue is the list of the sidebar, also while it still loads. */
export const useQueueShown = () => useClientSettings((settings) => settings.upNextEnabled);

type FoldId = "quiet" | "working" | "waiting" | "snoozed" | "settled";

/** A pinned thread shows it at a glance. The line is on the row itself, so it moves with a drag. */
const PINNED_ROW =
  "[&>li]:relative [&>li]:before:pointer-events-none [&>li]:before:absolute [&>li]:before:inset-y-2 [&>li]:before:start-0 [&>li]:before:z-10 [&>li]:before:w-0.75 [&>li]:before:rounded-full [&>li]:before:bg-primary [&_.lucide-pin]:fill-current [&_.lucide-pin]:text-primary";

interface PageFold {
  readonly id: FoldId;
  readonly section: SidebarSection;
  /** All that this device holds of it. Older settled threads can still be on their machines. */
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly count: number;
  /** More of them are on the machines, and only loading them tells which tab they are in. */
  readonly hasMore: boolean;
  readonly isExpanded: boolean;
  /** The rows that show. A closed fold still shows the open thread, like the shelves do. */
  readonly rows: ReadonlyArray<SidebarThreadSummary>;
}

const useFold = (id: FoldId) =>
  useLocalStorage(`t3code:sidebar:${id}-expanded`, id === "quiet", Schema.Boolean);

/** The shelves of the sidebar, open or closed as they are there. "Quiet" is only in the queue. */
function useFolds() {
  return {
    quiet: useFold("quiet"),
    working: useFold("working"),
    waiting: useFold("waiting"),
    snoozed: useFold("snoozed"),
    settled: useFold("settled"),
  } satisfies Record<FoldId, unknown>;
}

/** What a page shows. The keys and the selection read the same list as the page. */
function pageThreads(input: {
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly order: ReadonlyArray<string>;
  readonly now: string;
  readonly openKey: string | null;
  readonly folds: ReturnType<typeof useFolds>;
  /** The settled threads that the sidebar loaded for the open tab. Null on the other pages. */
  readonly settled: QueueProps["settled"] | null;
}): { queue: ReadonlyArray<SidebarThreadSummary>; folds: ReadonlyArray<PageFold> } {
  const { order, openKey, settled } = input;
  const byKey = new Map(input.threads.map((thread) => [upNextThreadKey(thread), thread]));
  const queued = new Set(order);
  const groups = groupOutsideUpNext(
    input.threads.filter((thread) => !queued.has(upNextThreadKey(thread))),
    input.now,
  );
  let room = settled === null ? PREVIEW_COUNT : Number.POSITIVE_INFINITY;
  const take = (threads: ReadonlyArray<SidebarThreadSummary>) => {
    const taken = threads.slice(0, room);
    room -= taken.length;
    return taken;
  };
  const queue = take(order.flatMap((key) => byKey.get(key) ?? []));
  const fold = (
    id: FoldId,
    section: SidebarSection,
    threads: ReadonlyArray<SidebarThreadSummary>,
  ): PageFold => {
    const isExpanded = input.folds[id][0];
    const rows = isExpanded
      ? threads
      : threads.filter((thread) => upNextThreadKey(thread) === openKey);
    return {
      id,
      section,
      threads,
      count: threads.length,
      hasMore: false,
      isExpanded,
      rows: take(rows),
    };
  };
  return {
    queue,
    folds: [
      fold("quiet", "active", groups.quiet),
      fold("working", "working", groups.working),
      fold("waiting", "waiting", groups.waiting),
      fold("snoozed", "snoozed", groups.snoozed),
      {
        ...fold("settled", "settled", groups.settled),
        ...(settled !== null && {
          count: groups.settled.length,
          hasMore: settled.count > groups.settled.length,
          rows: settled.rows,
        }),
      },
    ],
  };
}

/** The threads of the list from top to bottom: the ones of the open page while the queue shows. */
export function useQueueThreads(
  tabs: SidebarTabsState,
  listed: ReadonlyArray<SidebarThreadSummary>,
  settledRows: ReadonlyArray<SidebarThreadSummary>,
): ReadonlyArray<SidebarThreadSummary> {
  const isShown = useQueueShown();
  const snapshot = useUpNextStore((state) => state.snapshot);
  const order = useUpNextStore((state) => state.round.order);
  const folds = useFolds();
  // The results of a search are the list then.
  if (!isShown || snapshot === null || tabs.selectedTabId === null) return listed;
  const page = pageThreads({
    threads: tabs.threadsOf(tabs.tabId),
    order,
    now: snapshot.now,
    openKey: snapshot.open?.key ?? null,
    folds,
    settled: { rows: settledRows, count: settledRows.length },
  });
  return [...page.queue, ...page.folds.flatMap((fold) => fold.rows)];
}

/** What the menu of a group offers for all of its threads. */
const FOLD_ACTIONS: Record<FoldId, ReadonlyArray<BulkThreadAction>> = {
  quiet: ["unread", "snooze", "settle", "archive"],
  working: ["snooze"],
  waiting: ["snooze"],
  snoozed: ["wake", "wakeUnread", "settle", "archive"],
  settled: ["unsettle", "archive"],
};

const NO_OUTLINES: ReturnType<typeof useSidebarOutlines>["outlines"] = new Map();

/** The queue lists the threads of a group one by one, also when the group is closed. */
export function useOutlines(input: Parameters<typeof useSidebarOutlines>[0]) {
  const result = useSidebarOutlines(input);
  return useQueueShown()
    ? { ...result, outlines: NO_OUTLINES, orderedThreadKeys: input.threadKeys }
    : result;
}

function NextKey() {
  const gt = useGT();
  const key = useNextKeyLabel();
  return (
    <span
      data-queue-next-key=""
      className="pointer-events-none absolute end-2.5 bottom-1.5 z-10 flex h-5 items-center rounded-md border border-border bg-card px-1.5 text-2xs font-bold text-foreground"
    >
      {key ?? gt`Next`}
    </span>
  );
}

/** Cards that change their place glide there, and new ones fade in. */
function useGlide(list: RefObject<HTMLElement | null>) {
  const isStill = useRef(false);
  const before = useRef<ReadonlyMap<string, number> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures where the cards moved to in the DOM, to animate them from where they were
  useLayoutEffect(() => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[data-queue-item]") ?? [])];
    const now = new Map(items.map((item) => [item.dataset.queueItem!, item.offsetTop]));
    const old = before.current;
    before.current = now;
    const isPlaced = isStill.current;
    isStill.current = false;
    if (old === null || isPlaced || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    for (const item of items) {
      const key = item.dataset.queueItem!;
      const from = old.get(key);
      if (from === undefined) {
        item.animate([{ opacity: 0 }, {}], { duration: 200, easing: "ease-out" });
      } else if (from !== now.get(key)) {
        // It can still be on its way from the change before.
        const moving = new DOMMatrix(getComputedStyle(item).transform).m42;
        const by = from - now.get(key)! + moving;
        item.animate([{ transform: `translate3d(0,${by}px,0)` }, { transform: "none" }], {
          duration: 320,
          easing: "cubic-bezier(0.25, 0.9, 0.3, 1)",
        });
      }
    }
  });
  /** After a drop the cards already stand where they end up. */
  return () => {
    isStill.current = true;
  };
}

function Page(
  props: QueueProps & {
    readonly snapshot: UpNextSnapshot;
    readonly tabId: string;
    readonly name: string;
    readonly isOpen: boolean;
  },
) {
  const { tabs, tabId, isOpen, snapshot, renderRow } = props;
  const gt = useGT();
  const round = useUpNextStore((state) => state.round);
  const { order } = round;
  const folds = useFolds();
  const list = useRef<HTMLElement>(null);
  const skipGlide = useGlide(list);
  const threads = tabs.threadsOf(tabId);
  const openKey = snapshot.open?.key ?? null;
  const settled = isOpen ? props.settled : null;
  const page = pageThreads({ threads, order, now: snapshot.now, openKey, folds, settled });

  // The list stands still. It scrolls once for each thread that opens out of sight.
  const shownKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the row of a newly opened thread into view
  useEffect(() => {
    if (!isOpen || openKey === null || shownKey.current === openKey) return;
    const row = list.current?.querySelector(`[data-queue-item="${CSS.escape(openKey)}"]`);
    if (!row) return;
    shownKey.current = openKey;
    row.scrollIntoView({ block: "nearest" });
  });

  const openBulkMenu = useBulkThreadMenu();
  const latest = useRef(page.folds);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a menu reads the threads again after it loaded more of them, and after its question
  useLayoutEffect(() => {
    latest.current = page.folds;
  });
  const loadAllSettled = async () => {
    const load = await loadAllSettledThreads([...props.more.olderSettledShelf.environments.keys()]);
    // The threads reach this component with its next render.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (load.isComplete) return load;
    load.release();
    toastManager.add({ type: "error", title: gt`Could not load older threads. Retry` });
    return null;
  };
  const openFoldMenu = async (fold: PageFold, event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const { id, isExpanded } = fold;
    // The menu key sends no position.
    const box = event.currentTarget.getBoundingClientRect();
    const isKey = event.clientX === 0 && event.clientY === 0;
    const picked = await openBulkMenu({
      threads: fold.threads,
      readThreads: () => latest.current.find((item) => item.id === id)?.threads ?? [],
      actions: FOLD_ACTIONS[id],
      ...(id === "settled" && { loadAll: loadAllSettled }),
      after: [
        {
          id: "toggle",
          label: isExpanded
            ? gt`Hide ${{ section: labels[id] }}`
            : gt`Show ${{ section: labels[id] }}`,
        },
      ],
      position: isKey ? { x: box.left + 8, y: box.bottom } : { x: event.clientX, y: event.clientY },
      source: isKey ? "keyboard" : "mouse",
    });
    if (picked === "toggle") folds[id][1](!isExpanded);
  };

  const waiting = new Set(snapshot.waiting);
  const here = new Set(threads.map(upNextThreadKey));
  const next = upNextThread(snapshot);
  // Each page marks the thread that is next once its tab is open, so the mark slides in with it.
  // With all tabs in one list there is only one next thread, whatever tab is open.
  const nextKey =
    snapshot.tabs === "all" || next?.queued
      ? next?.key
      : isOpen
        ? snapshot.entries.find((entry) => here.has(entry.key))?.key
        : fromCursor(round, (key) => here.has(key)).find(
            (key) => here.has(key) && waiting.has(key) && key !== openKey,
          );
  const nextTab = next === null ? undefined : snapshot.tabNames.get(next.tabId);
  const isNextElsewhere = next !== null && !here.has(next.key);

  // A card layout can leave the pin out, so a screen reader takes it from here.
  const pinnedRole = (thread: SidebarThreadSummary) =>
    thread.pinnedAt == null
      ? { role: "presentation" }
      : { role: "group", "aria-label": gt`Pinned` };
  const card = (thread: SidebarThreadSummary) => {
    const key = upNextThreadKey(thread);
    const isNext = key === nextKey;
    // It waited in this round. It keeps its place until the round ends.
    const isDone = !waiting.has(key) && key !== openKey;
    return (
      <div
        key={key}
        {...pinnedRole(thread)}
        data-queue-item={key}
        data-queue-next={isNext ? "" : undefined}
        data-queue-done={isDone ? "" : undefined}
        data-queue-pinned={thread.pinnedAt == null ? undefined : ""}
        className={cn(
          "relative rounded-lg transition-opacity",
          thread.pinnedAt != null && PINNED_ROW,
          isDone && "opacity-45",
          isNext &&
            "bg-foreground/4 outline-1 -outline-offset-1 outline-foreground/30 outline-dashed",
        )}
      >
        {renderRow(thread, "active")}
        {isNext ? <NextKey /> : null}
      </div>
    );
  };
  const ignoresRead = use(IgnoresRead);
  const labels: Record<FoldId, string> = {
    quiet: ignoresRead ? gt`Not in the list` : gt`Nothing new`,
    working: gt({ context: "sidebar section" })`Working`,
    waiting: gt({ context: "sidebar section" })`Waiting`,
    snoozed: gt({ context: "sidebar section" })`Snoozed`,
    settled: gt({ context: "sidebar section" })`Settled`,
  };
  const shownFolds = page.folds.filter(({ count, hasMore }) => count > 0 || hasMore);
  return (
    <section
      ref={list}
      aria-label={props.name === "" ? gt`Up next` : props.name}
      className="relative h-full w-full shrink-0 overflow-y-auto [contain:strict] [scrollbar-width:none]"
    >
      <div role="presentation" className="flex min-h-full flex-col pt-1 pb-2">
        <DndContext
          sensors={props.sensors}
          collisionDetection={closestCenter}
          autoScroll={AUTO_SCROLL}
          onDragStart={({ active }) => props.onDragStart(String(active.id))}
          onDragEnd={({ active, over }: DragEndEvent) => {
            if (over === null || over.id === active.id) return;
            skipGlide();
            moveInUpNext(String(active.id), String(over.id));
          }}
        >
          <SortableContext
            items={page.queue.map(upNextThreadKey)}
            strategy={verticalListSortingStrategy}
          >
            {isOpen ? props.drafts : null}
            {page.queue.map(card)}
            {page.queue.length === 0 ? (
              <div className="px-2.5 pt-3 text-base font-bold">
                <T>Nothing waits here</T>
              </div>
            ) : null}
            {next === null || isNextElsewhere ? (
              <div className="px-2.5 pb-3 text-sm text-muted-foreground">
                {next === null
                  ? page.queue.length === 0
                    ? gt`All caught up.`
                    : null
                  : nextTab === undefined
                    ? null
                    : gt`Next goes to ${{ tab: nextTab }}.`}
              </div>
            ) : null}
            {isOpen ? <OfflineNote snapshot={snapshot} /> : null}
            {shownFolds.map((fold, index) => {
              const { id, section, count, hasMore, isExpanded, rows } = fold;
              return (
                // The groups are at the bottom, also when the list above is short.
                <div key={id} role="presentation" className={cn(index === 0 && "mt-auto pt-3")}>
                  <div data-queue-item={`fold:${id}`} data-queue-fold={id} className="mx-0.5 mt-1">
                    <CollapsibleSectionHeader
                      data-sidebar-row={`shelf:${id}`}
                      expanded={isExpanded}
                      onClick={() => folds[id][1](!isExpanded)}
                      onContextMenu={(event) => void openFoldMenu(fold, event)}
                      accessory={
                        <span className="font-normal tabular-nums">
                          {hasMore ? `${count}+` : count}
                        </span>
                      }
                    >
                      {labels[id]}
                    </CollapsibleSectionHeader>
                  </div>
                  {rows.map((thread) => (
                    <div
                      key={upNextThreadKey(thread)}
                      {...pinnedRole(thread)}
                      data-queue-item={upNextThreadKey(thread)}
                      data-queue-pinned={thread.pinnedAt == null ? undefined : ""}
                      className={cn(thread.pinnedAt != null && PINNED_ROW)}
                    >
                      {/* The arrow keys go from the heading to its rows and back. */}
                      {cloneElement(renderRow(thread, section), {
                        navigationParent: `shelf:${id}`,
                      })}
                    </div>
                  ))}
                  {id === "settled" && isOpen && isExpanded ? (
                    <MoreSettled {...props.more} />
                  ) : null}
                </div>
              );
            })}
          </SortableContext>
        </DndContext>
      </div>
    </section>
  );
}

/** Shows and loads more settled threads, like the shelf of the sidebar. */
function MoreSettled(props: QueueProps["more"]) {
  const gt = useGT();
  const { hiddenSettledCount, olderSettledShelf: shelf, olderSettledFailed: isFailed } = props;
  const count = Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  if (count === 0) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      data-sidebar-row="settled:more"
      data-sidebar-parent="shelf:settled"
      aria-disabled={shelf.loading}
      onClick={() => {
        if (shelf.loading) return;
        shelf.retry();
        // A failed page was already counted when it was first asked for.
        if (!isFailed) props.showMoreSettled();
      }}
    >
      <ChevronDownIcon />
      {shelf.loading
        ? gt`Loading`
        : isFailed
          ? gt`Could not load older threads. Retry`
          : gt`Show ${{ count }} more`}
    </Button>
  );
}

/** The threads that a machine without a connection would add. */
function OfflineNote({ snapshot }: { readonly snapshot: UpNextSnapshot }) {
  const gt = useGT();
  const { offline, names } = snapshot;
  if (offline.length === 0) return null;
  const machines = [
    ...new Set(offline.flatMap(({ thread }) => names.get(thread.environmentId) ?? [])),
  ].join(", ");
  return (
    <p className="px-2.5 py-1 text-xs text-muted-foreground">
      {gt`${{ count: offline.length }} hidden · ${{ machines }} offline`}
    </p>
  );
}

export function SidebarQueue(props: QueueProps) {
  const snapshot = useUpNextStore((state) => state.snapshot);
  const ignoresRead = useIgnoresRead();
  return snapshot === null ? null : (
    <IgnoresRead value={ignoresRead}>
      <Pages {...props} snapshot={snapshot} />
    </IgnoresRead>
  );
}

function Pages(props: QueueProps & { readonly snapshot: UpNextSnapshot }) {
  const { tabs } = props;
  const track = useRef<HTMLDivElement>(null);
  const pages = tabs.enabled ? tabs.tabs : [{ id: tabs.tabId, name: "" }];
  const order = pages.map((tab) => tab.id).join();
  const index = Math.max(
    0,
    pages.findIndex((tab) => tab.id === tabs.tabId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the pages in the DOM to the pager, which slides them outside React
  useLayoutEffect(() => {
    sidebarPager.attachPages(track.current, {
      index,
      count: pages.length,
      hasTabs: tabs.enabled,
      order,
      onSelect: (at) => {
        const tab = pages[at];
        // The key or click that ends a slide reads the tab right after this.
        if (tab !== undefined && tab.id !== tabs.tabId) flushSync(() => tabs.selectTab(tab.id));
      },
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for swipes while the queue shows
  useLayoutEffect(() => {
    const element = track.current?.parentElement;
    const stopListening = element ? sidebarPager.listen(element) : undefined;
    const stopFlushing = beforeUpNextInput(sidebarPager.flush);
    return () => {
      stopListening?.();
      stopFlushing();
      sidebarPager.attachPages(null, {
        index: 0,
        count: 0,
        hasTabs: false,
        order: "",
        onSelect: () => {},
      });
    };
  }, []);
  return (
    <li role="presentation" className="absolute inset-0 list-none overflow-clip">
      <div ref={track} className="flex h-full">
        {pages.map((tab) => (
          <Page
            {...props}
            key={tab.id}
            tabId={tab.id}
            name={tab.name}
            isOpen={tab.id === tabs.tabId}
          />
        ))}
      </div>
    </li>
  );
}
