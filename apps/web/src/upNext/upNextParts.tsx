/** Fork: the parts that the Up next section and the line under the composer share. */
import { useAtomValue } from "@effect/atom-react";
import type { UpNextEntry } from "@t3tools/client-runtime/fork/upNext";
import { DEFAULT_UP_NEXT_ROWS } from "@t3tools/client-runtime/fork/upNext";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { resolveSidebarTabStatus } from "@t3tools/client-runtime/state/sidebarTabs";
import { ListIcon } from "lucide-react";

import { AppIcon } from "../components/AppIcon";
import { sidebarTabStatus } from "../components/sidebar/sidebarTabStatus";
import type { MessageResolver } from "../i18n/messages";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { nextKeyLabel, useUpNextStore } from "./upNextStore";

/** The key that goes on from the open thread, as this user bound it. Null when none does. */
export function useNextKeyLabel(): string | null {
  const isDraft = useUpNextStore(({ snapshot }) => snapshot !== null && snapshot.routeKey === null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return (
    nextKeyLabel(keybindings, { isDraft, isRunning: true }) ??
    nextKeyLabel(keybindings, { isDraft, isRunning: false })
  );
}

/** The name of the row that lists the thread. A default name is translated, a user's own is not. */
export function upNextReason(entry: UpNextEntry, m: MessageResolver): string | null {
  if (entry.row === null) return null;
  const { id, name } = entry.row;
  return DEFAULT_UP_NEXT_ROWS.some((row) => row.id === id && row.name === name) ? m(name) : name;
}

export const upNextWait = (entry: UpNextEntry, m: MessageResolver) =>
  entry.since === 0 ? null : formatRelativeTimeLabel(new Date(entry.since).toISOString(), m);

export function UpNextStatusIcon({ entry }: { readonly entry: UpNextEntry }) {
  const kind = resolveSidebarTabStatus([
    { thread: entry.thread, isWoke: entry.row?.id === "woke" },
  ]);
  if (kind === null) return <ListIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  const status = sidebarTabStatus(kind);
  return <AppIcon slot={status.slot} className={cn("size-3.5", status.className)} />;
}
