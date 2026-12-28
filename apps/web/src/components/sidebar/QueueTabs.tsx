/**
 * Fork: the sidebar tabs while Up next is on: their names in large type, each with the number of
 * threads that want the user. The pages of the queue slide below them. See `SidebarQueue.tsx`.
 */
import { DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { type MouseEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { showContextMenuFallback } from "../../contextMenuFallback";
import { requestForkContextMenu } from "../../forkContextMenu";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { UpNextRulesEditor } from "../../upNext/UpNextRulesEditor";
import { useUpNextStore } from "../../upNext/upNextStore";
import { Popover, PopoverPopup } from "../ui/popover";
import { type EditedSidebarTab, SidebarTabEditorPopover } from "./SidebarTabBar";
import { sidebarPager } from "./swipePager";
import {
  SIDEBAR_TAB_DROP_ATTRIBUTE,
  SIDEBAR_TAB_DROP_NEW,
  type SidebarTabItem,
  type SidebarTabsState,
} from "./useSidebarTabs";

/** Pointing at a name for this long opens its tab. A pointer that only passes by does not. */
const DWELL_MS = 160;
/** A click on the open tab opens its menu, but not one that comes right after pointing at it. */
const MENU_AFTER_MS = 600;
const DROP_TARGET_CLASS = "bg-primary/20 ring-2 ring-inset ring-primary";

function TabName(props: {
  readonly tab: SidebarTabItem;
  readonly index: number;
  readonly isSelected: boolean;
  readonly isDropTarget: boolean;
  readonly canMove: boolean;
  readonly waitingCount: number;
  /** Opens the tab while a search hides the pages. Null while they show. */
  readonly onSelect: (() => void) | null;
  readonly onMenu: (anchor: HTMLElement, at?: { readonly x: number; readonly y: number }) => void;
}) {
  const { tab, index, waitingCount } = props;
  const gt = useGT();
  const dwell = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    disabled: !props.canMove,
  });
  return (
    <button
      ref={setNodeRef}
      {...listeners}
      {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: tab.id }}
      type="button"
      role="tab"
      aria-selected={props.isSelected}
      aria-label={
        waitingCount > 0 ? gt`${{ tab: tab.name }}, ${{ count: waitingCount }} waiting` : tab.name
      }
      data-sidebar-tab={tab.isDefault ? "default" : "custom"}
      data-status={tab.status?.kind}
      data-drop-target={props.isDropTarget ? "" : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "group relative flex cursor-pointer items-start gap-1 rounded-md pb-1 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isDragging && "z-10 opacity-70",
        props.isDropTarget && DROP_TARGET_CLASS,
      )}
      onPointerMove={(event) => {
        // A name that slides under a resting pointer is not pointed at.
        const moves = event.movementX !== 0 || event.movementY !== 0;
        if (!moves || event.buttons !== 0 || event.pointerType !== "mouse") return;
        if (props.onSelect !== null) return;
        clearTimeout(dwell.current);
        const name = event.currentTarget;
        dwell.current = setTimeout(() => sidebarPager.goToName(name), DWELL_MS);
      }}
      onPointerLeave={() => clearTimeout(dwell.current)}
      onClick={(event) => {
        clearTimeout(dwell.current);
        if (props.onSelect !== null) {
          props.onSelect();
          // The header shows recent searches for as long as something in it has the focus.
          event.currentTarget.blur();
        } else if (index !== sidebarPager.index()) sidebarPager.go(index);
        // A tab key clicks the name too. Only a pointer has a click count.
        else if (event.detail > 0 && sidebarPager.openFor() > MENU_AFTER_MS)
          props.onMenu(event.currentTarget);
      }}
      onContextMenu={(event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(dwell.current);
        props.onMenu(event.currentTarget, { x: event.clientX, y: event.clientY });
      }}
    >
      <span className="text-3xl leading-9 font-extrabold tracking-tight text-foreground/35 transition-colors duration-150 group-data-active:text-foreground">
        {tab.name}
      </span>
      {waitingCount > 0 ? (
        <span
          data-tab-count=""
          className="mt-0.5 text-xs leading-4 font-bold text-muted-foreground tabular-nums"
        >
          {waitingCount}
        </span>
      ) : null}
    </button>
  );
}

/** Shows only while Up next and the sidebar tabs are both on. */
export function QueueTabs({ tabs: state }: { readonly tabs: SidebarTabsState }) {
  const snapshot = useUpNextStore((store) => store.snapshot);
  return snapshot === null || !state.enabled ? null : <TabNames state={state} />;
}

function TabNames({ state }: { readonly state: SidebarTabsState }) {
  const gt = useGT();
  const snapshot = useUpNextStore((store) => store.snapshot);
  const [editing, setEditing] = useState<EditedSidebarTab | null>(null);
  const [rulesAnchor, setRulesAnchor] = useState<HTMLElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const saved = state.settings.tabs;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the names in the DOM to the pager, which slides them outside React
  useLayoutEffect(() => {
    sidebarPager.attachStrip(strip.current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for swipes while the names show
  useLayoutEffect(() => {
    const stop = sidebarPager.listen(bar.current!);
    const stopObserving = observeResize(bar.current!, () =>
      sidebarPager.attachStrip(strip.current),
    );
    return () => {
      stop();
      stopObserving();
      sidebarPager.attachStrip(null);
    };
  }, []);

  const addTab = () => {
    const tabId = state.createTab([]);
    if (tabId !== null && bar.current !== null) setEditing({ tabId, anchor: bar.current });
  };
  const openMenu = async (
    tab: SidebarTabItem | null,
    anchor: HTMLElement,
    position: { readonly x: number; readonly y: number },
  ) => {
    const at = tab === null ? -1 : saved.findIndex((item) => item.id === tab.id);
    const disabled = !state.canEdit;
    const canMove = tab !== null && !tab.isDefault;
    const items = [
      ...(tab === null ? [] : [{ id: "edit", label: gt`Edit tab…` }]),
      ...(canMove
        ? [
            { id: "left", label: gt`Move left`, disabled: disabled || at <= 0 },
            { id: "right", label: gt`Move right`, disabled: disabled || at >= saved.length - 1 },
          ]
        : []),
      { id: "new", label: gt`New tab…`, disabled, separatorBefore: tab !== null },
      { id: "rules", label: gt`Rules of Up next…` },
      ...(canMove
        ? [
            {
              id: "delete",
              label: gt`Delete tab`,
              destructive: true,
              disabled,
              separatorBefore: true,
            },
          ]
        : []),
    ];
    const picked = await (requestForkContextMenu(items, position) ??
      showContextMenuFallback(items, position));
    if (picked === "new") addTab();
    else if (picked === "rules") setRulesAnchor(bar.current);
    else if (tab === null) return;
    else if (picked === "edit") setEditing({ tabId: tab.id, anchor });
    else if (picked === "left") state.moveTab(tab.id, -1);
    else if (picked === "right") state.moveTab(tab.id, 1);
    else if (picked === "delete") state.deleteTab(tab.id);
  };

  const waiting = new Set(snapshot?.entries.map((entry) => entry.key));
  // The list leaves the open thread out, but it still waits.
  if (snapshot?.open?.waitsFor != null) waiting.add(snapshot.open.key);
  const waitingIn = (tab: SidebarTabItem) =>
    state.threadsOf(tab.id).filter((thread) => waiting.has(upNextThreadKey(thread))).length;
  const isNewTarget = state.dropTargetId === SIDEBAR_TAB_DROP_NEW;
  return (
    <div
      ref={bar}
      onContextMenu={(event) => {
        event.preventDefault();
        void openMenu(null, event.currentTarget, { x: event.clientX, y: event.clientY });
      }}
      className="overflow-clip py-1.5 mask-r-from-93% mask-l-from-97%"
    >
      <DndContext
        sensors={sensors}
        modifiers={[restrictToHorizontalAxis]}
        onDragEnd={({ active, over }) => {
          if (over && over.id !== active.id) state.moveTab(String(active.id), String(over.id));
        }}
      >
        <SortableContext
          items={state.tabs.filter((tab) => !tab.isDefault).map((tab) => tab.id)}
          strategy={horizontalListSortingStrategy}
        >
          <div
            ref={strip}
            role="tablist"
            aria-label={gt`Sidebar tabs`}
            data-sidebar-tabs=""
            className="relative flex w-max items-start gap-4 ps-2.5 pe-3"
          >
            <span
              aria-hidden
              data-sidebar-tab-marker=""
              className="absolute bottom-1 left-0 h-1 w-[100px] origin-left rounded-full bg-primary"
            />
            {state.tabs.map((tab, index) => (
              <TabName
                key={tab.id}
                tab={tab}
                index={index}
                isSelected={tab.id === state.selectedTabId}
                isDropTarget={state.dropTargetId === tab.id}
                canMove={state.canEdit && !tab.isDefault}
                waitingCount={waitingIn(tab)}
                onSelect={state.selectedTabId === null ? () => state.selectTab(tab.id) : null}
                onMenu={(anchor, at) => {
                  const box = anchor.getBoundingClientRect();
                  void openMenu(tab, anchor, at ?? { x: box.left, y: box.bottom + 2 });
                }}
              />
            ))}
            {state.canEdit ? (
              <button
                type="button"
                aria-label={gt`New tab`}
                data-sidebar-tab-add=""
                data-drop-target={isNewTarget ? "" : undefined}
                {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: SIDEBAR_TAB_DROP_NEW }}
                onClick={addTab}
                className={cn(
                  "mt-1.5 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isNewTarget && DROP_TARGET_CLASS,
                )}
              >
                <PlusIcon className="size-5" />
              </button>
            ) : null}
          </div>
        </SortableContext>
      </DndContext>
      <SidebarTabEditorPopover
        tabs={state}
        editing={editing}
        onClose={() => setEditing(null)}
        onNewTab={addTab}
      />
      <RulesPopover anchor={rulesAnchor} onClose={() => setRulesAnchor(null)}>
        <UpNextRulesEditor />
      </RulesPopover>
    </div>
  );
}

function RulesPopover(props: {
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Popover open={props.anchor !== null} onOpenChange={(open) => open || props.onClose()}>
      <PopoverPopup anchor={props.anchor} width="md" align="start" padding="compact">
        <div className="max-h-[70vh] overflow-y-auto">{props.children}</div>
      </PopoverPopup>
    </Popover>
  );
}
