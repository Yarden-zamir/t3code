import { useAtomValue } from "@effect/atom-react";
import { filteredOlderSettledPageCap } from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";

import { openSidebarTabAtom, sidebarTabsAtom } from "./forkSidebarTabs.ts";

const shelfTabAtom = Atom.make((get) =>
  get(sidebarTabsAtom) === null ? null : get(openSidebarTabAtom).tabId,
);

/** Fork: the key of the open sidebar tab, which reads its own pages. Empty without tabs. */
export const useForkShelfKey = () => useAtomValue(shelfTabAtom) ?? "";

/** With tabs, one page for each step of the shelf: few of the threads can be in the tab. */
export const useForkPageCap = (visibleCount: number) =>
  useAtomValue(shelfTabAtom) === null
    ? {}
    : { maxPagesPerEnvironment: filteredOlderSettledPageCap(visibleCount) };
