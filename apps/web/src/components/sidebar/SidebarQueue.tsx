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
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import { forkPartitionThreadList } from "@t3tools/client-runtime/state/fork-terminal-threads";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

import { useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import type { SidebarThreadSummary } from "../../types";
import { useNextKeyLabel } from "../../upNext/upNextParts";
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
import { sidebarPager } from "./swipePager";
import type { SidebarTabsState } from "./useSidebarTabs";

/** A page beside the open one shows this many rows of a fold: enough for the slide. */
const PREVIEW_COUNT = 12;
const AUTO_SCROLL = { threshold: { x: 0, y: 0.1 } };

interface QueueProps {
  readonly tabs: SidebarTabsState;
  readonly renderRow: (thread: SidebarThreadSummary, section: SidebarSection) => ReactNode;
  readonly drafts: ReactNode;
  /** The sensor of the sidebar: it also drops threads on a tab and in the chat. */
  readonly sensors: SensorDescriptor<SensorOptions>[];
  readonly onDragStart: (threadKey: string) => void;
  /** The settled threads of the open tab, which the sidebar loads in parts. */
  readonly settled: {
    readonly rows: ReadonlyArray<SidebarThreadSummary>;
    readonly count: number;
  };
  readonly more: { readonly hiddenSettledCount: number; readonly showMoreSettled: () => void };
}

/** Whether the queue is the list of the sidebar, also while it still loads. */
export const useQueueShown = () => useClientSettings((settings) => settings.upNextEnabled);

/** The rows of the sidebar in the order of the queue, for the keys that go through them. */
export function useQueueOrder(threadKeys: ReadonlyArray<string>): ReadonlyArray<string> {
  const isShown = useQueueShown();
  const order = useUpNextStore((state) => state.round.order);
  if (!isShown) return threadKeys;
  const listed = new Set(threadKeys);
  const queue = order.filter((key) => listed.has(key));
  const queued = new Set(queue);
  return [...queue, ...threadKeys.filter((key) => !queued.has(key))];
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

/** The shelves of the sidebar, open or closed as they are there. "Quiet" is only in the queue. */
function Fold(props: {
  readonly id: "quiet" | "working" | "waiting" | "snoozed" | "settled";
  readonly label: string;
  readonly count: number;
  readonly children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useLocalStorage(
    `t3code:sidebar:${props.id}-expanded`,
    props.id === "quiet",
    Schema.Boolean,
  );
  if (props.count === 0) return null;
  return (
    <div role="presentation">
      <div data-queue-item={`fold:${props.id}`} data-queue-fold={props.id} className="mx-0.5 mt-1">
        <CollapsibleSectionHeader
          data-sidebar-row={`shelf:${props.id}`}
          expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          accessory={<span className="font-normal tabular-nums">{props.count}</span>}
        >
          {props.label}
        </CollapsibleSectionHeader>
      </div>
      {expanded ? props.children() : null}
    </div>
  );
}

function Page(
  props: QueueProps & {
    readonly snapshot: UpNextSnapshot;
    readonly tabId: string;
    readonly name: string;
    readonly isOpen: boolean;
  },
) {
  const { tabs, tabId, isOpen, snapshot, renderRow, settled } = props;
  const gt = useGT();
  const order = useUpNextStore((state) => state.round.order);
  const list = useRef<HTMLElement>(null);
  const skipGlide = useGlide(list);

  const threads = new Map(tabs.threadsOf(tabId).map((thread) => [upNextThreadKey(thread), thread]));
  const queue = order.flatMap((key) => threads.get(key) ?? []);
  const queued = new Set(order);
  const { pinnedThreads, activeThreads, workingThreads, waitingThreads, ...rest } =
    forkPartitionThreadList({
      threads: [...threads].flatMap(([key, thread]) => (queued.has(key) ? [] : thread)),
      now: snapshot.now,
      workingShelfEnabled: true,
    });
  const waiting = new Set(snapshot.entries.map((entry) => entry.key));
  // Each page marks its own next thread, so the mark slides in with the page.
  const nextKey = snapshot.entries.find((entry) => threads.has(entry.key))?.key;
  const next = upNextThread(snapshot);
  const nextTab = next === null ? undefined : snapshot.tabNames.get(next.tabId);

  const card = (thread: SidebarThreadSummary) => {
    const key = upNextThreadKey(thread);
    const isNext = key === nextKey;
    // It waited in this round. It keeps its place until the round ends.
    const isDone = !waiting.has(key) && key !== snapshot.open?.key;
    return (
      <div
        key={key}
        role="presentation"
        data-queue-item={key}
        data-queue-next={isNext ? "" : undefined}
        data-queue-done={isDone ? "" : undefined}
        className={cn(
          "relative rounded-lg transition-opacity",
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
  const rows = (threads: ReadonlyArray<SidebarThreadSummary>, section: SidebarSection) =>
    (isOpen ? threads : threads.slice(0, PREVIEW_COUNT)).map((thread) => (
      <div
        key={upNextThreadKey(thread)}
        role="presentation"
        data-queue-item={upNextThreadKey(thread)}
      >
        {renderRow(thread, section)}
      </div>
    ));
  const quiet = [...pinnedThreads, ...activeThreads];
  return (
    <section
      ref={list}
      aria-label={props.name === "" ? gt`Up next` : props.name}
      className="relative h-full w-full shrink-0 overflow-y-auto pt-1 pb-6 [contain:strict] [scrollbar-width:none]"
    >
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
        <SortableContext items={queue.map(upNextThreadKey)} strategy={verticalListSortingStrategy}>
          {isOpen ? props.drafts : null}
          {queue.map(card)}
          {queue.length === 0 ? (
            <div className="px-2.5 py-3">
              <div className="text-base font-bold">
                <T>Nothing waits here</T>
              </div>
              <div className="text-sm text-muted-foreground">
                {next === null
                  ? gt`All caught up.`
                  : nextTab === undefined
                    ? null
                    : gt`Next goes to ${{ tab: nextTab }}.`}
              </div>
            </div>
          ) : null}
          {isOpen ? <OfflineNote snapshot={snapshot} /> : null}
          <Fold id="quiet" label={gt`Nothing new`} count={quiet.length}>
            {() => rows(quiet, "active")}
          </Fold>
          <Fold
            id="working"
            label={gt({ context: "sidebar section" })`Working`}
            count={workingThreads.length}
          >
            {() => rows(workingThreads, "working")}
          </Fold>
          <Fold
            id="waiting"
            label={gt({ context: "sidebar section" })`Waiting`}
            count={waitingThreads.length}
          >
            {() => rows(waitingThreads, "waiting")}
          </Fold>
          <Fold
            id="snoozed"
            label={gt({ context: "sidebar section" })`Snoozed`}
            count={rest.snoozedThreads.length}
          >
            {() => rows(rest.snoozedThreads, "snoozed")}
          </Fold>
          <Fold
            id="settled"
            label={gt({ context: "sidebar section" })`Settled`}
            count={isOpen ? settled.count : rest.settledThreads.length}
          >
            {() => (
              <>
                {rows(isOpen ? settled.rows : rest.settledThreads, "settled")}
                {isOpen && props.more.hiddenSettledCount > 0 ? (
                  <Button size="xs" variant="ghost-muted" onClick={props.more.showMoreSettled}>
                    <T>Show more</T>
                  </Button>
                ) : null}
              </>
            )}
          </Fold>
        </SortableContext>
      </DndContext>
    </section>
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
  return snapshot === null ? null : <Pages {...props} snapshot={snapshot} />;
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
      sidebarPager.attachPages(null, { index: 0, count: 0, order: "", onSelect: () => {} });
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
