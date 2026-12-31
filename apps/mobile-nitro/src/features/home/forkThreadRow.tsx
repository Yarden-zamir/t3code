/** Fork: what a thread row takes from the fork, so that the upstream row has one import for it. */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import type { MenuEntry } from "../../ui/ContextMenu.tsx";
import { withForkEntries } from "./forkTabActions.ts";

export { handleForkThreadEntry } from "./forkTabActions.ts";
export { UpNextPinnedLine } from "../upNext/forkUpNextList.tsx";
export { useThreadCardLayout } from "./forkThreadCardLayout.ts";

/** Up next lists a thread until the user decides, so there it is neither read nor unread. */
function withoutMarkUnread(menu: ReadonlyArray<MenuEntry>): MenuEntry[] {
  return menu.flatMap((entry) => {
    if (entry.id === "mark-unread") return [];
    if (entry.children === undefined) return [entry];
    const children = withoutMarkUnread(entry.children);
    return children.length === 0 ? [] : [{ ...entry, children }];
  });
}

/** The menu of a row with the pinned skills and "Assign to tab". */
export function threadRowMenu(
  menu: ReadonlyArray<MenuEntry>,
  thread: EnvironmentThreadShell,
  yourTurn: boolean | undefined,
): ReadonlyArray<MenuEntry> {
  return withForkEntries(yourTurn === true ? withoutMarkUnread(menu) : menu, thread);
}
