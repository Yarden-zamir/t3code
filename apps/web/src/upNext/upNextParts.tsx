/** Fork: the parts that the Up next section and the line under the composer share. */
import { useAtomValue } from "@effect/atom-react";
import type { UpNextEntry, UpNextThread } from "@t3tools/client-runtime/fork/upNext";
import { DEFAULT_UP_NEXT_ROWS } from "@t3tools/client-runtime/fork/upNext";
import {
  isWoke,
  threadRuleRowStatus,
  threadRuleStatusLabel,
} from "@t3tools/client-runtime/fork/threadRules";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { resolveSidebarTabStatus } from "@t3tools/client-runtime/state/sidebarTabs";
import { ListIcon } from "lucide-react";

import { AppIcon } from "../components/AppIcon";
import { sidebarTabStatus } from "../components/sidebar/sidebarTabStatus";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import type { MessageResolver } from "../i18n/messages";
import { useComposerDraftStore } from "../composerDraftStore";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { nextKeyLabel, type UpNextSnapshot, useUpNextStore } from "./upNextStore";

/** The key that goes on from the open thread, as this user bound it. Null when none does. */
export function useNextKeyLabel(): string | null {
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const route = useUpNextStore(({ snapshot }) => snapshot?.route ?? null);
  // Only what changes the key: whether there is text, and whether it has more than one line.
  const prompt = useComposerDraftStore((state) => {
    const text = (route === null ? null : state.getComposerDraft(route))?.prompt.trim() ?? "";
    return text === "" ? "" : text.includes("\n") ? "a\nb" : "a";
  });
  const isRunning = useUpNextStore(
    ({ snapshot }) => snapshot?.open?.thread.runtime?.status === "running",
  );
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return nextKeyLabel(keybindings, { isRunning, sendShortcut, prompt });
}

/** What the thread is doing. A message of a guest waits beside any other status. */
function upNextStatusLabel(thread: UpNextThread, m: MessageResolver): string | undefined {
  const status = threadRuleRowStatus(thread);
  if (hasGuestRequest(thread, status)) return threadRuleStatusLabel("request", m);
  return status === "ready" ? undefined : threadRuleStatusLabel(status, m);
}

const hasGuestRequest = (thread: UpNextThread, status: ReturnType<typeof threadRuleRowStatus>) =>
  status !== "approval" && status !== "input" && (thread.pendingGuestMessageCount ?? 0) > 0;

/** The status, project and machine of the thread: two threads can have the same title. */
export function upNextFacts(
  { thread }: Pick<UpNextEntry, "thread">,
  names: UpNextSnapshot["names"],
  m: MessageResolver,
): ReadonlyArray<string | undefined> {
  return [
    upNextStatusLabel(thread, m),
    names.get(`${thread.environmentId}:${thread.projectId}`),
    names.get(thread.environmentId),
  ];
}

/** The name of the row that lists the thread. A default name is translated, a user's own is not. */
export function upNextReason(entry: UpNextEntry, m: MessageResolver): string | null {
  if (entry.row === null) return null;
  const { id, name } = entry.row;
  return DEFAULT_UP_NEXT_ROWS.some((row) => row.id === id && row.name === name) ? m(name) : name;
}

/** `minute` is the clock of `useNowMinute`. */
export const upNextWait = (entry: UpNextEntry, minute: string, m: MessageResolver) =>
  entry.since === 0
    ? null
    : formatRelativeTimeLabel(
        new Date(entry.since).toISOString(),
        m,
        Math.max(entry.since, Date.parse(minuteIso(minute))),
      );

export const minuteIso = (minute: string) => `${minute}:00.000Z`;

export function UpNextStatusIcon({ thread }: { readonly thread: UpNextThread }) {
  const now = minuteIso(useNowMinute());
  const kind = hasGuestRequest(thread, threadRuleRowStatus(thread))
    ? "request"
    : resolveSidebarTabStatus([{ thread, isWoke: isWoke(thread, now) }]);
  if (kind === null) return <ListIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  const status = sidebarTabStatus(kind);
  return <AppIcon slot={status.slot} className={cn("size-3.5", status.className)} />;
}
