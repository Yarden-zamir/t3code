/**
 * Fork: the sidebar tabs and Up next in the Chats list. The hooks in `HomeScreen.tsx` and its rows
 * call only this.
 */
import { openTabShowsThread } from "@t3tools/client-runtime/fork/sidebarTabView";
import type {
  buildThreadListItems,
  buildThreadListRowItems,
  ThreadListPendingTask,
} from "@t3tools/client-runtime/state/thread-list";
import { DEFAULT_SIDEBAR_TAB_ID } from "@t3tools/client-runtime/state/sidebarTabs";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type ReactNode, useMemo } from "react";
import { View } from "nitro-ui-renderer";

import { m } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { threadRuleContextAtom } from "../../state/forkListedThreads.ts";
import { openSidebarTabAtom, sidebarTabsAtom } from "../../state/forkSidebarTabs.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import {
  buildUpNextListRows,
  upNextCaughtUp,
  upNextLayout,
  upNextShelf,
  type UpNextShelfKind,
  useUpNextList,
} from "../upNext/forkUpNextList.tsx";
import { chatsPinsMenu, hasPinsAtom } from "../pins/ForkMessagePin.tsx";
import { ForkTabBar } from "./ForkTabBar.tsx";

export type ShelfKind = UpNextShelfKind;

/** The open tab with what decides its threads, or null without tabs. */
const openTabAtom = Atom.make((get) => {
  const tabs = get(sidebarTabsAtom);
  if (tabs === null) return null;
  const { compiled } = tabs;
  return { compiled, state: get(openSidebarTabAtom), context: get(threadRuleContextAtom) };
});
const isFilteredAtom = Atom.map(
  preferencesAtom,
  ({ threadListFilters }) =>
    threadListFilters.environmentId !== null || threadListFilters.projectKey !== null,
);

export function useForkList(visible: boolean, searching: boolean) {
  const upNext = useUpNextList(visible, searching);
  const openTab = useAtomValueWhileVisible(openTabAtom, visible);
  const isFiltered = useAtomValueWhileVisible(isFilteredAtom, visible);
  const hasPins = useAtomValueWhileVisible(hasPinsAtom, visible);
  return useMemo(
    // A search covers every tab.
    () => ({
      upNext,
      tab: searching ? null : openTab,
      tabId: openTab?.state.tabId ?? null,
      isFiltered,
      hasPins,
    }),
    [upNext, searching, openTab, isFiltered, hasPins],
  );
}
export type ForkList = ReturnType<typeof useForkList>;

/** "Pinned messages" in the header menu of Chats, while one pin or more exists. */
export const pinsMenu = (list: ForkList) => (list.hasPins ? { menus: [chatsPinsMenu()] } : {});

type LayoutInput = Parameters<typeof buildThreadListItems>[0];

const NOBODY: ReadonlySet<string> = new Set();

export function layoutOf(list: ForkList, plain: typeof buildThreadListItems, input: LayoutInput) {
  const { tab, upNext } = list;
  const yourTurn = upNext?.yourTurn ?? NOBODY;
  if (tab === null) return { ...upNextLayout(upNext, plain, input), yourTurn, settledLabel: null };
  const layout = upNextLayout(upNext, plain, {
    ...input,
    threads: input.threads.filter((thread) => openTabShowsThread(tab.state, thread, tab)),
  });
  const { unloadedSettledCount = 0 } = input;
  return {
    ...layout,
    yourTurn,
    // Only loading tells in which tab the older ones are.
    settledLabel:
      unloadedSettledCount > 0 ? `${layout.settledCount - unloadedSettledCount}+` : null,
  };
}

const YOUR_TURN = Symbol("your turn");
const COUNT_LABEL = Symbol("count label");

/** The rows of the list. A thread that waits until the user decides has a mark. */
export function rowsOf<P extends ThreadListPendingTask>(
  layout: ReturnType<typeof layoutOf>,
  plain: typeof buildThreadListRowItems<P>,
  input: Parameters<typeof buildUpNextListRows<P>>[1],
) {
  const rows = "upNext" in layout ? buildUpNextListRows(layout, input) : plain(input);
  const { yourTurn, settledLabel } = layout;
  if (yourTurn.size === 0 && settledLabel === null) return rows;
  return rows.map((row) => {
    if (row.type === "list-settled-shelf" && settledLabel !== null)
      return { ...row, [COUNT_LABEL]: settledLabel };
    return row.type === "list-thread" &&
      yourTurn.has(`${row.item.thread.environmentId}:${row.item.thread.id}`)
      ? { ...row, [YOUR_TURN]: true }
      : row;
  });
}
export const isYourTurn = (row: object) => YOUR_TURN in row;

interface ShelfRow {
  readonly type: string;
  readonly [COUNT_LABEL]?: string;
}
export const shelfOf = (list: ForkList, row: ShelfRow) => ({
  ...upNextShelf(list.upNext, row.type),
  ...(row[COUNT_LABEL] === undefined ? {} : { count: row[COUNT_LABEL] }),
});

/** The row at the top of the list that says why nothing is there, if nothing is. */
export function emptyRows(list: ForkList, items: ReadonlyArray<ShelfRow>) {
  const { tab } = list;
  const isNothing = (row: ShelfRow) => row.type === "list-pending" || row[COUNT_LABEL] === "0+";
  if (tab === null || !items.every(isNothing)) return upNextCaughtUp(list.upNext, items);
  const rules = tab.compiled.byId.get(tab.state.tabId)?.rules ?? [];
  const isFirst = tab.state.tabId === DEFAULT_SIDEBAR_TAB_ID;
  const detail = list.isFiltered
    ? m(msg("The filters of the list can hide its threads."))
    : isFirst
      ? m(msg("All your threads are in other tabs."))
      : rules.length > 0
        ? m(msg("No thread matches its rules now. Change the rules on web or desktop."))
        : m(msg("Hold a thread in another tab and pick Assign to tab."));
  const data = { title: m(msg("No threads in this tab")), detail };
  return [{ type: "empty" as const, key: "fork-tab-empty", data }];
}

/** The tabs with the list below. Each tab starts at its top. */
export function ForkTabs(props: { readonly list: ForkList; readonly children: ReactNode }) {
  const { tab, tabId } = props.list;
  const focused = useIsFocused();
  if (tabId === null) return props.children;
  return (
    <>
      {tab === null ? null : <ForkTabBar visible={focused} />}
      <View key={tabId} layout={{ flex: 1 }}>
        {props.children}
      </View>
    </>
  );
}
