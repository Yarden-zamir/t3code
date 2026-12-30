/**
 * Fork parts of the sidebar thread list header (`Sidebar.tsx`): the Filter menu, the filter
 * chips and the sidebar tabs. The sidebar imports this module once and keeps one line per hook.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { knownSlotLayout, THREAD_CARD_ELEMENTS } from "@t3tools/contracts/slotLayout";
import * as Schema from "effect/Schema";
import type { ComponentProps } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import {
  isSidebarThreadUnread,
  resolveNextUnreadThreadKey,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import {
  buildSidebarFilterOptions,
  countHiddenThreadsNeedingUser,
  isActiveSidebarFilter,
  SIDEBAR_FILTER_FIELDS,
  type SidebarFilter,
} from "../filters/sidebarFilters.logic";
import type { SidebarFilterLabeler } from "./sidebarFilterLabels";
import {
  type SidebarFilterChangeHandler,
  SidebarFilterChips,
  SidebarFilterMenu,
  type SidebarFilterProjectRows,
  type SidebarFilterSection,
} from "./SidebarFilterMenu";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { getClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { runKeybindingCommand } from "../../shortcuts/commandRunner";
import { goOn, readUpNext } from "../../upNext/upNextStore";
import { SidebarTabBar } from "./SidebarTabBar";
import { useQueueShown } from "./SidebarQueue";
import type { useSidebarFilters } from "./useSidebarFilters";

export { hasReadState } from "../../upNext/ignoresRead";
export { QueueTabs } from "./QueueTabs";
export { SidebarQueue, useOutlines, useQueueShown, useQueueThreads } from "./SidebarQueue";
export { makeSidebarFilterLabeler } from "./sidebarFilterLabels";
export { useSidebarFilters } from "./useSidebarFilters";
export { useSidebarTabs } from "./useSidebarTabs";
export { ForkNewTerminalThreadButton } from "./ForkNewTerminalThreadButton";
export { isProjectPinShortcut } from "../ProjectPinButton";
export { useSidebarProjectGroupSnapshots } from "../../hooks/useSidebarProjectGroups";
export { registerCommandRunner } from "../../shortcuts/commandRunner";
export { refuseBlockedArchive } from "../../hooks/refuseBlockedArchive";
export {
  readForkDeleteNotice,
  readForkThreadMenuState,
} from "../../hooks/useForkTerminalThreadState";
export { type SettledTogether, useSettleTogether } from "./groupThreadAction";
export { showThreadMenu } from "./threadSkillMenu";
export {
  showThreadActionMenu,
  type ThreadActionPreset,
  useSidebarKeyboard,
} from "../focusLevels/useSidebarKeyboard";

/** The card of a thread row. The hosted app has no primary machine, so it keeps the built-in one. */
export function useCardLayout() {
  const stored = usePrimarySettings((settings) => settings.threadCardLayouts.desktop);
  return stored === null ? null : knownSlotLayout(stored, THREAD_CARD_ELEMENTS);
}

/** Whether the Waiting shelf is open. */
export const useWaitingShelf = () =>
  useLocalStorage("t3code:sidebar:waiting-expanded", false, Schema.Boolean);

type FilterState = Pick<
  ReturnType<typeof useSidebarFilters>,
  "ownerFilterEnabled" | "listedThreads" | "storedFilters" | "clearFilters"
>;

/** What the menu and the chips read: the stored filters and the project filter. */
export interface SidebarFilterView {
  readonly state: FilterState;
  /** The project scope, or the hidden projects. */
  readonly project: SidebarFilter;
  /** The sorted project groups. */
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly label: SidebarFilterLabeler;
  readonly onChange: SidebarFilterChangeHandler;
}

/** Every filter in menu order, one per field. */
function sidebarFilters(view: SidebarFilterView): SidebarFilter[] {
  const all = [view.project, ...view.state.storedFilters];
  return SIDEBAR_FILTER_FIELDS.flatMap((field) => all.filter((filter) => filter.field === field));
}

function buildSections(view: SidebarFilterView): SidebarFilterSection[] {
  const filters = sidebarFilters(view);
  return SIDEBAR_FILTER_FIELDS.filter(
    (field) => field !== "owner" || view.state.ownerFilterEnabled,
  ).flatMap((field) => {
    const filter = filters.find((candidate) => candidate.field === field);
    const options = buildSidebarFilterOptions({
      field,
      filters,
      groups: view.groups,
      threads: view.state.listedThreads,
      label: (value) => view.label(field, value),
    });
    const selected = filter?.values ?? [];
    // One value cannot narrow anything, but a project is also where a new thread starts.
    const useful = field === "project" ? options.length > 0 : options.length > 1;
    return useful || selected.length > 0
      ? [{ field, operator: filter?.operator ?? "is", selected, options }]
      : [];
  });
}

export function FilterMenu(
  props: {
    readonly view: SidebarFilterView;
    readonly projectRows: SidebarFilterProjectRows;
  } & Pick<ComponentProps<typeof SidebarFilterMenu>, "open" | "onOpenChange">,
) {
  const { view } = props;
  return (
    <SidebarFilterMenu
      open={props.open}
      onOpenChange={props.onOpenChange}
      activeCount={sidebarFilters(view).filter(isActiveSidebarFilter).length}
      buildSections={() => buildSections(view)}
      onChange={view.onChange}
      projectRows={props.projectRows}
    />
  );
}

/** The chips of the active filters, each with the hidden threads that need the user. */
export function FilterChips({ view }: { readonly view: SidebarFilterView }) {
  const active = sidebarFilters(view).filter(isActiveSidebarFilter);
  const hidden =
    active.length === 0
      ? null
      : countHiddenThreadsNeedingUser({
          filters: active,
          groups: view.groups,
          threads: view.state.listedThreads,
        });
  return (
    <SidebarFilterChips
      chips={active.map((filter) => ({
        ...filter,
        labels: filter.values.map((value) => view.label(filter.field, value)),
        hiddenNeedingUser: hidden?.get(filter.field) ?? 0,
      }))}
      onChange={view.onChange}
      onClearAll={view.state.clearFilters}
    />
  );
}

/**
 * Below the header: the filter chips and the sidebar tabs. A single-thread tab is a tab pick too, so
 * `onOpenThread` ends the search.
 */
export function HeaderFilterRows({
  filters: view,
  ...tabBar
}: { readonly filters: SidebarFilterView } & ComponentProps<typeof SidebarTabBar>) {
  // The queue has its own tabs, above the header.
  const isQueueShown = useQueueShown();
  return (
    <>
      <FilterChips view={view} />
      {tabBar.tabs.enabled && !isQueueShown ? <SidebarTabBar {...tabBar} /> : null}
    </>
  );
}

/** Where settle and snooze go while Up next is on, or null for the order of the sidebar. */
export const upNextAfterPark = (keys: ReadonlySet<string> = new Set()) =>
  readUpNext() === null ? null : () => goOn({ kind: "parked", keys });

export const projectGroupOf = (
  groups: readonly SidebarProjectSnapshot[],
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">,
) =>
  groups.find((group) =>
    group.memberProjectRefs.some(
      (ref) => ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
    ),
  ) ?? null;

/** The first unread thread below the open one, in the order of the sidebar. */
export function nextUnreadThread(
  threadKeys: readonly string[],
  currentThreadKey: string | null,
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
) {
  const visits = useUiStateStore.getState().threadLastVisitedAtById;
  const isUnread = (key: string) => {
    const thread = threadByKey.get(key);
    if (!thread) return false;
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, visits[key]);
    return isSidebarThreadUnread({ ...thread, lastVisitedAt });
  };
  const key = resolveNextUnreadThreadKey({ threadKeys, currentThreadKey, isUnread });
  return key === null ? undefined : threadByKey.get(key);
}

/** "Next unread thread" goes to the next thread of Up next while it is on. */
export function openUpNextThread(): boolean {
  if (readUpNext() === null) return false;
  goOn({ kind: "press" });
  return true;
}

/** The keys for the thread below and above, when the user gave them to Up next. */
export function traverseUpNext(direction: "previous" | "next", event: KeyboardEvent): boolean {
  if (readUpNext() === null || getClientSettings().upNextThreadKeys !== "upNext") return false;
  event.preventDefault();
  event.stopPropagation();
  if (direction === "next") goOn({ kind: "press" });
  else runKeybindingCommand("navigation.back");
  return true;
}
