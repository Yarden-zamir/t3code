/** Fork: Up next as the Chats list. `forkChatsList.tsx` puts it into `HomeScreen.tsx`. */
import {
  buildUpNextListLayout,
  buildUpNextListRows,
  type UpNextListLayout,
} from "@t3tools/client-runtime/fork/upNextList";
import type {
  buildThreadListItems,
  ThreadListLayout,
} from "@t3tools/client-runtime/state/thread-list";
import { msg } from "gt-i18n";
import { useMemo } from "react";
import { View } from "nitro-ui-renderer";

import { m } from "../../i18n/messages.ts";
import { useAtomValueWhileVisible } from "../../lib/useAtomValueWhileVisible.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { useTheme } from "../../ui/theme.ts";
import { upNextAtom } from "./forkUpNextState.ts";

export { buildUpNextListRows };

export const UP_NEXT_SHELF_LABELS = {
  waiting: msg({ context: "thread list section" })`Waiting`,
  quiet: msg("Nothing new"),
  leftOut: msg("Not in the list"),
} as const;

const SHELF_PREFERENCE = {
  waiting: "upNextWaitingShelfExpanded",
  quiet: "upNextQuietShelfExpanded",
  leftOut: "upNextQuietShelfExpanded",
} as const;

export type UpNextShelfKind = keyof typeof UP_NEXT_SHELF_LABELS;

/** The list while Up next is on and nobody searches, else null. */
export function useUpNextList(visible: boolean, searching: boolean) {
  const { snapshot, round } = useAtomValueWhileVisible(upNextAtom, visible);
  const preferences = useAtomValueWhileVisible(preferencesAtom, visible);
  const { upNextIgnoresRead, upNextQuietShelfExpanded, upNextWaitingShelfExpanded } = preferences;
  const isOn = snapshot !== null && !searching;
  const { order } = round;
  return useMemo(
    () =>
      isOn
        ? {
            order,
            quietExpanded: upNextQuietShelfExpanded,
            waitingExpanded: upNextWaitingShelfExpanded,
            ignoresRead: upNextIgnoresRead,
            quietKind: upNextIgnoresRead ? ("leftOut" as const) : ("quiet" as const),
            /** Read and unread mean nothing in these rows: each one is the turn of the user. */
            yourTurn: new Set(upNextIgnoresRead ? order : []),
          }
        : null,
    [isOn, order, upNextIgnoresRead, upNextQuietShelfExpanded, upNextWaitingShelfExpanded],
  );
}

type List = ReturnType<typeof useUpNextList>;

export const upNextLayout = (
  list: List,
  plain: typeof buildThreadListItems,
  input: Parameters<typeof buildThreadListItems>[0],
): ThreadListLayout | UpNextListLayout =>
  list === null ? plain(input) : buildUpNextListLayout(input, list);

/** What the header row of a shelf that only Up next has says and does. */
export function upNextShelf(list: List, type: string) {
  const kind: UpNextShelfKind | null =
    type === "list-waiting-shelf"
      ? "waiting"
      : type === "list-quiet-shelf"
        ? (list?.quietKind ?? "quiet")
        : null;
  if (kind === null) return null;
  const key = SHELF_PREFERENCE[kind];
  return { kind, onToggle: () => void savePreferences({ [key]: !readPreferences()[key] }) };
}

/** The row at the top of the list when nothing waits, and no row while something does. */
export function upNextCaughtUp(list: List, items: ReadonlyArray<{ readonly type: string }>) {
  const first = items.find(({ type }) => type !== "list-pending");
  if (list === null || first === undefined || first.type === "list-thread") return [];
  const data = { title: m(msg("All caught up.")), detail: m(msg("No thread waits for you.")) };
  return [{ type: "empty" as const, key: "up-next-empty", data }];
}

/** A pinned thread shows it at a glance, as on the desktop. */
export function UpNextPinnedLine() {
  const theme = useTheme();
  return (
    <View
      layout={{ position: "absolute", left: 4, top: 10, bottom: 10, width: 3 }}
      style={{ background: theme.primary, cornerRadius: 1.5 }}
    />
  );
}
