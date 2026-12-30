/**
 * Fork: the bar of sidebar tabs, under the Search field. A tab holds threads, or is a view with
 * rules over the same threads. Drop a thread on a tab to assign it there, or on the empty end of
 * the bar to make a new tab.
 */
import type { SidebarTab, SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { isKnownThreadRule } from "@t3tools/contracts/sidebarTabs";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { SIDEBAR_TAB_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts/forkKeybindings";
import { T, useGT } from "gt-react";
import { BanIcon, BellOffIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { AppIcon, SidebarTabIcon, TAB_ICON_IDS } from "../AppIcon";
import { DndContext, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { restrictToHorizontalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { showContextMenuFallback } from "~/contextMenuFallback";
import { requestForkContextMenu } from "~/forkContextMenu";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { SidebarThreadSummary } from "../../types";
import { ThreadRuleSet, type ThreadRuleSetProps } from "../filters/ThreadRuleEditor";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ShortcutHint, ShortcutTrigger } from "../focusLevels/ShortcutHint";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import {
  DEFAULT_SIDEBAR_TAB_ID,
  DEFAULT_SIDEBAR_TAB_NAME,
  fitSidebarTabItems,
} from "./sidebarTabs.logic";
import { THREAD_CARD_TITLE_CLASS } from "./threadCardParts";
import {
  SIDEBAR_TAB_DROP_ATTRIBUTE,
  SIDEBAR_TAB_DROP_MORE,
  SIDEBAR_TAB_DROP_NEW,
  type SidebarTabsState,
  type SidebarTabItem,
} from "./useSidebarTabs";

const attentionKeyframes: Keyframe[] = [
  { transform: "rotate(0deg)" },
  { transform: "rotate(-4deg)" },
  { transform: "rotate(4deg)" },
  { transform: "rotate(-2deg)" },
  { transform: "rotate(0deg)" },
];

/**
 * Plays a short wiggle when a tab starts to need the user. It runs a fixed number of times and
 * stops: a looping animation repaints on every frame (see AGENTS.md).
 */
function useAttentionWiggle(element: HTMLElement | null, attentionKey: string | null) {
  useEffect(() => {
    if (element === null || attentionKey === null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = element.animate(attentionKeyframes, {
      duration: 450,
      iterations: 3,
      easing: "ease-in-out",
    });
    return () => animation.cancel();
  }, [attentionKey, element]);
}

/**
 * The status icon of the most urgent thread, else the tab's own icon. A tab with neither an icon
 * nor a name shows the dot, so it never renders empty. A squeezed tab gives its icon's room
 * to its name.
 */
function TabIcon(props: { tab: SidebarTabItem; squeezed: boolean }) {
  const { tab } = props;
  if (tab.status !== null) {
    return <AppIcon slot={tab.status.slot} className={cn("size-3.5", tab.status.className)} />;
  }
  if (props.squeezed && tab.showName) return null;
  const icon = tab.icon === "none" && !tab.showName ? undefined : tab.icon;
  return <SidebarTabIcon icon={icon} className="size-3.5 text-muted-foreground" />;
}

/** What a tab shows: the favicon of a single thread, the status or tab icon, the name and count. */
function TabLabel(props: {
  tab: SidebarTabItem;
  project: EnvironmentProject | null;
  /**
   * The tab does not fit whole. It drops the count and the tab icon before it cuts the name; the
   * tooltip keeps the count.
   */
  squeezed?: boolean;
}) {
  const squeezed = props.squeezed === true;
  const { tab, project } = props;
  const single = tab.singleThread;
  return (
    <>
      {single !== null && project !== null ? (
        <ProjectFavicon project={project} className="size-3.5 shrink-0" />
      ) : null}
      <TabIcon tab={tab} squeezed={squeezed} />
      {single !== null ? (
        <span className={cn(THREAD_CARD_TITLE_CLASS, "max-w-36 min-w-0 truncate text-xs")}>
          {single.title}
        </span>
      ) : (
        <>
          {tab.showName ? <span className="max-w-32 min-w-0 truncate">{tab.name}</span> : null}
          {squeezed ? null : (
            <span className="shrink-0 text-muted-foreground/80 tabular-nums">
              {tab.threadCount}
            </span>
          )}
        </>
      )}
    </>
  );
}

/** The open tab shows that it keeps the notifications of other tabs back. */
function MuteMark({ tab }: { tab: SidebarTabItem }) {
  return tab.mutesOtherTabs ? (
    <BellOffIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
  ) : null;
}

const TAB_BOX_CLASS = "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs";
const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToParentElement];

function tabTooltip(tab: SidebarTabItem) {
  const statusLabel = tab.status === null ? "" : `, ${tab.status.label}`;
  return tab.singleThread === null
    ? `${tab.name}: ${tab.threadCount} threads${statusLabel}`
    : `${tab.singleThread.title} (${tab.name})${statusLabel}`;
}

function TabButton(props: {
  tab: SidebarTabItem;
  selected: boolean;
  dropTarget: boolean;
  /** The bar is narrower than this tab, which then shows its name without the count. */
  squeezed: boolean;
  project: EnvironmentProject | null;
  routeThreadKey: string | null;
  jumpCommand: KeybindingCommand | null;
  /** The tab can move by drag. The first tab stays first, and touch layouts do not reorder. */
  sortable: boolean;
  onSelect: () => void;
  onOpenThread: (thread: SidebarThreadSummary) => void;
  onEdit: (anchor: HTMLElement) => void;
}) {
  const { tab, selected, dropTarget } = props;
  const [element, setElement] = useState<HTMLButtonElement | null>(null);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    disabled: !props.sortable,
  });
  useAttentionWiggle(element, tab.needsAttention ? (tab.status?.kind ?? null) : null);
  const single = tab.singleThread;
  const singleActive =
    single !== null && props.routeThreadKey === `${single.environmentId}:${single.id}`;
  const tooltip = tabTooltip(tab);
  return (
    <Tooltip>
      <ShortcutTrigger
        command={props.jumpCommand}
        context={{ sidebarFocus: true }}
        render={
          <button
            ref={(node) => {
              setElement(node);
              setNodeRef(node);
            }}
            {...listeners}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            type="button"
            role="tab"
            aria-selected={selected}
            // Hooks for theme CSS: the tab, its state, and the status of its most urgent thread.
            data-sidebar-tab={tab.isDefault ? "default" : "custom"}
            data-selected={selected ? "" : undefined}
            data-status={tab.status?.kind}
            data-attention={tab.needsAttention ? "" : undefined}
            data-drop-target={dropTarget ? "" : undefined}
            data-dragging={isDragging ? "" : undefined}
            aria-label={tooltip}
            {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: tab.id }}
            className={cn(
              // A tab can shrink a little and end its name with an ellipsis, so a rounding error
              // of the fit never cuts it mid-word.
              TAB_BOX_CLASS,
              "min-w-0 shrink cursor-pointer outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              single !== null
                ? singleActive
                  ? "bg-sidebar-row-active text-sidebar-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-row-hover"
                : selected
                  ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
                  : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              tab.needsAttention && "bg-current/8 ring-1 ring-inset ring-current/30",
              tab.needsAttention && tab.status?.className,
              dropTarget && "bg-primary/10 text-primary ring-1 ring-inset ring-primary/40",
              isDragging && "z-10 opacity-80",
            )}
            onClick={() => (single === null ? props.onSelect() : props.onOpenThread(single))}
            onContextMenu={(event) => {
              event.preventDefault();
              props.onEdit(event.currentTarget);
            }}
          />
        }
      >
        <TabLabel tab={tab} project={props.project} squeezed={props.squeezed} />
        {selected ? <MuteMark tab={tab} /> : null}
      </ShortcutTrigger>
      <TooltipPopup side="bottom">
        {tooltip}
        <ShortcutHint command={props.jumpCommand} context={{ sidebarFocus: true }} />
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * The tabs that do not fit the bar. A drag over the button opens the menu, so a hidden tab still
 * takes a dropped thread.
 */
function MoreTabsMenu(props: {
  tabs: readonly SidebarTabItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dropTargetId: string | null;
  projectFor: (thread: SidebarThreadSummary) => EnvironmentProject | null;
  onSelect: (tab: SidebarTabItem) => void;
  /** The open tab does not fit whole, so the button gives up its chevron to the tab's name. */
  compact: boolean;
}) {
  // The button carries the color of a hidden tab that needs the user.
  const attention = props.tabs.find((tab) => tab.needsAttention) ?? null;
  const label = `${props.tabs.length} more ${props.tabs.length === 1 ? "tab" : "tabs"}`;
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange} modal={false}>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-sidebar-tab-more=""
            data-attention={attention !== null ? "" : undefined}
            data-drop-target={props.dropTargetId === SIDEBAR_TAB_DROP_MORE ? "" : undefined}
            {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: SIDEBAR_TAB_DROP_MORE }}
            className={cn(
              TAB_BOX_CLASS,
              "shrink-0 cursor-pointer gap-0.5 text-muted-foreground outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              attention !== null && "bg-current/8 ring-1 ring-inset ring-current/30",
              attention?.status?.className,
              props.dropTargetId === SIDEBAR_TAB_DROP_MORE &&
                "bg-primary/10 text-primary ring-1 ring-inset ring-primary/40",
            )}
          />
        }
      >
        <span className="tabular-nums">+{props.tabs.length}</span>
        {props.compact ? null : <AppIcon slot="tabs.more" className="size-3.5" />}
      </MenuTrigger>
      <MenuPopup align="end">
        {props.tabs.map((tab) => (
          <MenuItem
            key={tab.id}
            {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: tab.id }}
            onClick={() => props.onSelect(tab)}
          >
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5",
                props.dropTargetId === tab.id && "text-primary",
              )}
            >
              <TabLabel
                tab={tab}
                project={tab.singleThread === null ? null : props.projectFor(tab.singleThread)}
              />
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/**
 * The width that each tab needs, from an invisible copy of the tabs, and the width that the bar
 * has. Both update with the tabs and with the sidebar width.
 */
function useTabWidths(tabIds: readonly string[]) {
  const tabCount = tabIds.length;
  // The copies re-render as new elements when the set of tabs changes.
  const tabIdsKey = tabIds.join("\n");
  const [listElement, setListElement] = useState<HTMLDivElement | null>(null);
  const [measureElement, setMeasureElement] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState<number | null>(null);
  const [gap, setGap] = useState(0);
  const [widths, setWidths] = useState<readonly number[]>([]);
  useEffect(() => {
    if (listElement === null) return;
    return observeResize(listElement, (entries) => {
      const entry = entries.at(-1);
      if (entry === undefined) return;
      setAvailable(entry.contentRect.width);
      // A theme can change the gap between tabs.
      setGap(Number.parseFloat(getComputedStyle(listElement).columnGap) || 0);
    });
  }, [listElement]);
  // The copies of the tabs change size when a name, count or status changes. The observer
  // reports each change, and `observeResize` commits it before paint, so a tab that does not
  // fit never flashes in the bar. Sidebar renders that change nothing measure nothing.
  useEffect(() => {
    if (measureElement === null) return;
    const children = Array.from(measureElement.children);
    return observeResize(children, () => {
      // The layout width: a theme can rotate a tab, which must not widen its slot.
      const next = children.map((child) => (child instanceof HTMLElement ? child.offsetWidth : 0));
      setWidths((current) =>
        current.length === next.length && current.every((width, index) => width === next[index])
          ? current
          : next,
      );
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new tab set replaces the measured children, so the observer must follow them.
  }, [measureElement, tabIdsKey]);
  // The last measured child is a sample of the "more" button.
  const measured = widths.length === tabCount + 1;
  return {
    setListElement,
    setMeasureElement,
    available: measured ? available : null,
    gap,
    tabWidths: measured ? widths.slice(0, tabCount) : null,
    moreWidth: measured ? widths[tabCount]! : 0,
  };
}

export function SidebarTabBar(props: {
  tabs: SidebarTabsState;
  /** A thread drag is in progress, so the bar shows a "+" that takes a drop for a new tab. */
  dragging: boolean;
  routeThreadKey: string | null;
  projectFor: (thread: SidebarThreadSummary) => EnvironmentProject | null;
  onOpenThread: (thread: SidebarThreadSummary) => void;
}) {
  const { tabs: state } = props;
  const [editing, setEditing] = useState<EditedSidebarTab | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // The Edit button stays through a search: its loss would resize the bar and refit the tabs.
  const selected = state.tabs.find((tab) => tab.id === state.tabId) ?? null;

  const { setListElement, setMeasureElement, available, gap, tabWidths, moreWidth } = useTabWidths(
    state.tabs.map((tab) => tab.id),
  );
  const visibleIndexes =
    available === null || tabWidths === null
      ? state.tabs.map((_, index) => index)
      : fitSidebarTabItems({
          widths: tabWidths,
          available,
          gap,
          moreWidth,
          selectedIndex: state.tabs.findIndex((tab) => tab.id === state.tabId),
        });
  const visibleTabs = visibleIndexes.map((index) => state.tabs[index]!);
  const hiddenTabs = state.tabs.filter((_, index) => !visibleIndexes.includes(index));
  // At the narrowest sidebar the open tab alone can be wider than the bar. The fit keeps it anyway.
  const squeezedIndex =
    visibleIndexes.length === 1 &&
    available !== null &&
    tabWidths !== null &&
    tabWidths[visibleIndexes[0]!]! > available - (hiddenTabs.length > 0 ? moreWidth + gap : 0)
      ? visibleIndexes[0]!
      : null;

  // A drag over the "more" button opens its menu, and the end of that drag closes it again.
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreOpenedByDrag, setMoreOpenedByDrag] = useState(false);
  const [seenDrag, setSeenDrag] = useState({
    dropTargetId: state.dropTargetId,
    dragging: props.dragging,
  });
  if (seenDrag.dropTargetId !== state.dropTargetId || seenDrag.dragging !== props.dragging) {
    setSeenDrag({ dropTargetId: state.dropTargetId, dragging: props.dragging });
    if (
      state.dropTargetId === SIDEBAR_TAB_DROP_MORE &&
      seenDrag.dropTargetId !== SIDEBAR_TAB_DROP_MORE
    ) {
      setMoreOpenedByDrag(true);
      setMoreOpen(true);
    } else if (!props.dragging && moreOpenedByDrag) {
      setMoreOpenedByDrag(false);
      setMoreOpen(false);
    }
  }

  // Drag a tab to reorder the tabs. Not on the mobile layout, where a drag scrolls.
  const reorderable = !useSidebar().isMobile && state.canEdit;
  const reorderSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const sortableTabIds = visibleTabs.filter((tab) => !tab.isDefault).map((tab) => tab.id);
  const reorderTabs = ({ active, over }: DragEndEvent) => {
    if (over === null || active.id === over.id) return;
    state.moveTab(String(active.id), String(over.id));
  };

  const newTabTarget = state.dropTargetId === SIDEBAR_TAB_DROP_NEW;
  // The tab bar's right-click menu and the editors make a tab here. The editor then opens on it.
  const createTabAndEdit = () => {
    const id = state.createTab([]);
    // The new tab renders on the next frame; anchor the editor to the bar until then.
    if (id !== null && barRef.current !== null) {
      setEditing({ tabId: id, anchor: barRef.current });
    }
  };
  const openBarMenu = async (position: { x: number; y: number }) => {
    const items = [{ id: "new", label: "New tab", disabled: !state.canEdit }];
    const clicked = await (requestForkContextMenu(items, position) ??
      showContextMenuFallback(items, position));
    if (clicked === "new") createTabAndEdit();
  };
  return (
    <div
      ref={barRef}
      className="flex items-center gap-1 px-2 pb-1.5"
      // No "+" button: it read as "new thread". A right-click on the bar, outside a tab, makes a
      // tab, and so does a thread dropped on the "+" that a drag shows.
      onContextMenu={(event) => {
        // A tab opens its own editor and marks the event handled.
        if (event.defaultPrevented) return;
        event.preventDefault();
        void openBarMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      <div
        ref={setListElement}
        role="tablist"
        aria-label="Sidebar tabs"
        data-sidebar-tabs=""
        className="relative flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
      >
        <DndContext sensors={reorderSensors} modifiers={TAB_DRAG_MODIFIERS} onDragEnd={reorderTabs}>
          <SortableContext items={sortableTabIds} strategy={horizontalListSortingStrategy}>
            {visibleTabs.map((tab, index) => (
              <TabButton
                key={tab.id}
                tab={tab}
                jumpCommand={SIDEBAR_TAB_JUMP_KEYBINDING_COMMANDS[index] ?? null}
                selected={tab.id === state.selectedTabId}
                dropTarget={state.dropTargetId === tab.id}
                squeezed={squeezedIndex !== null && state.tabs[squeezedIndex] === tab}
                project={tab.singleThread === null ? null : props.projectFor(tab.singleThread)}
                routeThreadKey={props.routeThreadKey}
                sortable={reorderable && !tab.isDefault}
                onSelect={() => state.selectTab(tab.id)}
                onOpenThread={props.onOpenThread}
                onEdit={(anchor) => setEditing({ tabId: tab.id, anchor })}
              />
            ))}
          </SortableContext>
        </DndContext>
        {hiddenTabs.length > 0 ? (
          <MoreTabsMenu
            tabs={hiddenTabs}
            open={moreOpen}
            onOpenChange={setMoreOpen}
            dropTargetId={state.dropTargetId}
            projectFor={props.projectFor}
            compact={squeezedIndex !== null}
            onSelect={(tab) =>
              tab.singleThread === null
                ? state.selectTab(tab.id)
                : props.onOpenThread(tab.singleThread)
            }
          />
        ) : null}
        {/* The widths of every tab and of the "more" button, at their natural size. */}
        <div
          ref={setMeasureElement}
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 flex"
        >
          {/* Each copy carries the theme hooks of a selected tab, so theme CSS sizes it too. */}
          {state.tabs.map((tab) => (
            <span
              key={tab.id}
              data-sidebar-tab={tab.isDefault ? "default" : "custom"}
              data-selected=""
              className={cn(TAB_BOX_CLASS, "shrink-0 font-medium")}
            >
              <TabLabel
                tab={tab}
                project={tab.singleThread === null ? null : props.projectFor(tab.singleThread)}
              />
              <MuteMark tab={tab} />
            </span>
          ))}
          <span data-sidebar-tab-more="" className={cn(TAB_BOX_CLASS, "shrink-0 gap-0.5")}>
            <span className="tabular-nums">+{state.tabs.length}</span>
            <AppIcon slot="tabs.more" className="size-3.5" />
          </span>
        </div>
      </div>
      {/* During a thread drag the edit button's slot takes a drop for a new tab, at the same
          size, so the tabs do not reflow. */}
      {props.dragging && state.canEdit ? (
        <div
          aria-label="Drop here for a new tab"
          data-sidebar-tab-new=""
          data-drop-target={newTabTarget ? "" : undefined}
          {...{ [SIDEBAR_TAB_DROP_ATTRIBUTE]: SIDEBAR_TAB_DROP_NEW }}
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground",
            newTabTarget && "border-primary/60 bg-primary/10 text-primary",
          )}
        >
          <AppIcon slot="tabs.new" />
        </div>
      ) : selected !== null ? (
        <SidebarHeaderIconButton
          label={`Edit tab ${selected.name}`}
          onClick={(event) => setEditing({ tabId: selected.id, anchor: event.currentTarget })}
        >
          <AppIcon slot="tabs.edit" />
        </SidebarHeaderIconButton>
      ) : null}
      <SidebarTabEditorPopover
        tabs={state}
        editing={editing}
        onClose={() => setEditing(null)}
        onNewTab={createTabAndEdit}
      />
    </div>
  );
}

export interface EditedSidebarTab {
  readonly tabId: string;
  readonly anchor: HTMLElement;
}

/** The editor of a tab, at the tab or at the button that opened it. */
export function SidebarTabEditorPopover(props: {
  readonly tabs: SidebarTabsState;
  readonly editing: EditedSidebarTab | null;
  readonly onClose: () => void;
  readonly onNewTab: () => void;
}) {
  const { tabs: state, editing, onClose, onNewTab } = props;
  const savedTabs = state.settings.tabs;
  const isDefault = editing?.tabId === DEFAULT_SIDEBAR_TAB_ID;
  const tab = savedTabs.find((saved) => saved.id === editing?.tabId);
  return (
    <Popover
      open={editing !== null && (tab !== undefined || isDefault)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverPopup anchor={editing?.anchor ?? null} width="md" align="start" padding="compact">
        <EditorAccess canEdit={state.canEdit}>
          {isDefault ? (
            <SidebarDefaultTabEditor
              defaultTab={state.settings.defaultTab}
              onChange={(update) => state.setDefaultTab(update)}
              canEdit={state.canEdit}
              onNewTab={onNewTab}
            />
          ) : tab === undefined ? null : (
            <SidebarTabEditor
              // Keyed by tab, so a name typed for one tab never renames another.
              key={tab.id}
              tab={tab}
              index={savedTabs.indexOf(tab)}
              tabCount={savedTabs.length}
              ruleOptions={(field) => state.ruleOptions(field, tab.id)}
              onRename={(name) => state.renameTab(tab.id, name)}
              onSetLook={(look) => state.setTabLook(tab.id, look)}
              onChangeRules={(change) => state.changeTabRules(tab.id, change)}
              onMove={(by) => state.moveTab(tab.id, by)}
              onDelete={() => {
                onClose();
                state.deleteTab(tab.id);
              }}
              canEdit={state.canEdit}
              onNewTab={onNewTab}
            />
          )}
        </EditorAccess>
      </PopoverPopup>
    </Popover>
  );
}

/** Without the permission to save, the editor shows what is set, and why it cannot change. */
function EditorAccess(props: { canEdit: boolean; children: ReactNode }) {
  return (
    <fieldset
      disabled={!props.canEdit}
      className="min-w-0 [&:disabled_:is(button,input)]:opacity-64"
    >
      {props.canEdit ? null : (
        <p className="pb-2 text-xs text-warning-foreground">
          These tabs cannot change here. Connect to a server that lets you change settings.
        </p>
      )}
      {props.children}
    </fieldset>
  );
}

function SidebarTabEditor(props: {
  tab: SidebarTab;
  index: number;
  tabCount: number;
  ruleOptions: ThreadRuleSetProps["ruleOptions"];
  onRename: (name: string) => void;
  onSetLook: (look: TabLook & { readonly mutesOtherTabs?: boolean }) => void;
  onChangeRules: ThreadRuleSetProps["onChangeRules"];
  onMove: (by: 1 | -1) => void;
  onDelete: () => void;
  canEdit: boolean;
  onNewTab: () => void;
}) {
  const { tab } = props;
  const [name, setName] = useState(tab.name);
  // The name the editor saved last, so a blur and the close that follows save once.
  const savedName = useRef(tab.name);
  const deleted = useRef(false);
  const commitName = () => {
    const trimmed = name.trim();
    if (deleted.current || trimmed.length === 0 || trimmed === savedName.current) return;
    savedName.current = trimmed;
    props.onRename(trimmed);
  };
  // Closing the popover unmounts the input without a blur, so the name also saves on close.
  const commitNameOnClose = useEffectEvent(commitName);
  useEffect(() => () => commitNameOnClose(), []);
  const knownRules = tab.rules.filter(isKnownThreadRule);
  const isView = knownRules.some((rule) => rule.field === "tab");
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Input
        size="sm"
        value={name}
        aria-label="Tab name"
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter") commitName();
        }}
      />
      <TabLookEditor look={tab} onChange={props.onSetLook} canEdit={props.canEdit} />
      <MuteOtherTabsSwitch
        checked={tab.mutesOtherTabs === true}
        onChange={(mutesOtherTabs) => props.onSetLook({ mutesOtherTabs })}
        canEdit={props.canEdit}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">
          {knownRules.length === 0
            ? "No rules. The tab holds the threads that you drag into it."
            : isView
              ? "A view: it shows the threads of other tabs that match every rule."
              : "Holds every thread that matches every rule, and the threads that you drag into it."}
        </span>
      </div>
      <ThreadRuleSet
        rules={tab.rules}
        ruleOptions={props.ruleOptions}
        onChangeRules={props.onChangeRules}
      />
      <div className="flex gap-1">
        <Button
          variant="ghost"
          size="xs"
          disabled={props.index <= 0}
          onClick={() => props.onMove(-1)}
        >
          Move left
        </Button>
        <Button
          variant="ghost"
          size="xs"
          disabled={props.index >= props.tabCount - 1}
          onClick={() => props.onMove(1)}
        >
          Move right
        </Button>
      </div>
      <EditorFooter>
        <NewTabButton onClick={props.onNewTab} />
        <Button
          variant="destructive"
          size="xs"
          className="ms-auto"
          onClick={() => {
            deleted.current = true;
            props.onDelete();
          }}
        >
          Delete tab
        </Button>
      </EditorFooter>
    </div>
  );
}

type TabLook = { readonly icon?: string; readonly showName?: boolean };

/**
 * The icon and the name of a tab. `none` hides the icon. Without a choice the tab shows the
 * dot. The icons come from `AppIcon`, so a theme icon pack shows here too.
 */
function TabLookEditor(props: {
  look: { readonly icon?: string | undefined; readonly showName?: boolean | undefined };
  onChange: (look: TabLook) => void;
  canEdit: boolean;
}) {
  const current = props.look.icon ?? "dot";
  const showName = props.look.showName !== false;
  const choice = (id: string, label: string, icon: ReactNode) => (
    <Tooltip key={id}>
      <TooltipTrigger
        render={
          <button
            type="button"
            role="radio"
            aria-checked={current === id}
            aria-label={label}
            className={cn(
              "flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              current === id && "bg-accent text-foreground ring-1 ring-inset ring-ring",
            )}
            onClick={() => props.onChange({ icon: id })}
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Tab icon" className="grid grid-cols-9 gap-0.5">
        {TAB_ICON_IDS.map((id) =>
          choice(id, id === "dot" ? "Dot" : id, <SidebarTabIcon icon={id} />),
        )}
        {choice("none", "No icon", <BanIcon aria-hidden className="size-4" />)}
      </div>
      <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        Show the name on the tab
        <Switch
          size="sm"
          checked={showName}
          disabled={!props.canEdit}
          onCheckedChange={(checked) => props.onChange({ showName: Boolean(checked) })}
        />
      </label>
    </div>
  );
}

function MuteOtherTabsSwitch(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  canEdit: boolean;
}) {
  const gt = useGT();
  return (
    <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="flex flex-col gap-0.5">
        <span className="text-foreground">
          <T>Mute other tabs</T>
        </span>
        <span>
          <T>While this tab is open, notifications from other tabs wait without a sound.</T>
        </span>
      </span>
      <Switch
        size="sm"
        aria-label={gt`Mute other tabs`}
        checked={props.checked}
        disabled={!props.canEdit}
        onCheckedChange={(checked) => props.onChange(Boolean(checked))}
      />
    </label>
  );
}

/** The first tab: its name and look, and whether it shows every thread or the threads in no other tab. */
function SidebarDefaultTabEditor(props: {
  defaultTab: SidebarTabs["defaultTab"];
  onChange: (update: (tab: SidebarTabs["defaultTab"]) => SidebarTabs["defaultTab"]) => void;
  canEdit: boolean;
  onNewTab: () => void;
}) {
  const { defaultTab } = props;
  const [name, setName] = useState(defaultTab.name ?? "");
  const savedName = useRef(defaultTab.name ?? "");
  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed === savedName.current) return;
    savedName.current = trimmed;
    props.onChange(({ name: _name, ...rest }) =>
      trimmed.length === 0 ? rest : { ...rest, name: trimmed },
    );
  };
  // Closing the popover unmounts the input without a blur.
  const commitNameOnClose = useEffectEvent(commitName);
  useEffect(() => () => commitNameOnClose(), []);
  const showsAll = defaultTab.show === "all";
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Input
        size="sm"
        value={name}
        placeholder={DEFAULT_SIDEBAR_TAB_NAME}
        aria-label="First tab name"
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter") commitName();
        }}
      />
      <TabLookEditor
        look={defaultTab}
        onChange={(look) => props.onChange((tab) => ({ ...tab, ...look }))}
        canEdit={props.canEdit}
      />
      <MuteOtherTabsSwitch
        checked={defaultTab.mutesOtherTabs === true}
        onChange={(mutesOtherTabs) => props.onChange((tab) => ({ ...tab, mutesOtherTabs }))}
        canEdit={props.canEdit}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">This tab shows</span>
        <div className="flex gap-1">
          <Button
            variant={showsAll ? "ghost" : "secondary"}
            size="xs"
            onClick={() => props.onChange((tab) => ({ ...tab, show: "untabbed" }))}
          >
            Threads in no other tab
          </Button>
          <Button
            variant={showsAll ? "secondary" : "ghost"}
            size="xs"
            onClick={() => props.onChange((tab) => ({ ...tab, show: "all" }))}
          >
            All threads
          </Button>
        </div>
      </div>
      <EditorFooter>
        <NewTabButton onClick={props.onNewTab} />
      </EditorFooter>
    </div>
  );
}

/**
 * The way to a new tab without a right-click or a drag, for touch screens and the keyboard.
 */
function NewTabButton(props: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="xs" onClick={props.onClick}>
      <PlusIcon />
      New tab
    </Button>
  );
}

function EditorFooter(props: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-1 border-t border-border pt-2">{props.children}</div>
  );
}
