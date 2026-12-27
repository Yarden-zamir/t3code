/** Fork: the parts that the Up next section and the line under the composer share. */
import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { OpenRequestKind } from "@t3tools/client-runtime/fork/openRequests";
import type { UpNextEntry } from "@t3tools/client-runtime/fork/upNext";
import { DEFAULT_UP_NEXT_ROWS } from "@t3tools/client-runtime/fork/upNext";
import {
  isWoke,
  threadRuleRowStatus,
  threadRuleStatusLabel,
} from "@t3tools/client-runtime/fork/threadRules";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { resolveSidebarTabStatus } from "@t3tools/client-runtime/state/sidebarTabs";
import * as Atom from "effect/reactivity/Atom";
import { ListIcon } from "lucide-react";

import { AppIcon } from "../components/AppIcon";
import { sidebarTabStatus } from "../components/sidebar/sidebarTabStatus";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import type { MessageResolver } from "../i18n/messages";
import { useComposerDraftStore } from "../composerDraftStore";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentThreadDetails } from "../state/threads";
import { nextKeyLabel } from "./nextKey";
import { type UpNextSnapshot, useUpNextStore } from "./upNextStore";

const { queuedCountAtom } = environmentThreadDetails;
const NO_QUEUE_ATOM = Atom.make(0);

/** The key that goes on from the open thread, as this user bound it. Null when none does. */
export function useNextKeyLabel(): string | null {
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const route = useUpNextStore(({ snapshot }) => snapshot?.route ?? null);
  // Only what changes the key: whether there is text, and whether it needs the modifier.
  const prompt = useComposerDraftStore((state) => {
    const text = (route === null ? null : state.getComposerDraft(route))?.prompt ?? "";
    if (text.trim() === "") return "";
    return composerRequiresModifier("mod-enter-multiline", text) ? "a\n" : "a";
  });
  const isRunning = useUpNextStore(
    ({ snapshot }) => snapshot?.open?.thread.runtime?.status === "running",
  );
  const threadRef = route === null || typeof route === "string" ? null : route;
  const hasQueue =
    useAtomValue(threadRef === null ? NO_QUEUE_ATOM : queuedCountAtom(threadRef)) > 0;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return nextKeyLabel(keybindings, { isRunning, sendShortcut, prompt, hasQueue });
}

/** The status, project and machine of the thread: two threads can have the same title. */
export function upNextFacts(
  { thread, waitsFor }: UpNextEntry,
  names: UpNextSnapshot["names"],
  m: MessageResolver,
): ReadonlyArray<string | undefined> {
  const status = threadRuleRowStatus(thread);
  return [
    waitsFor === null
      ? status === "ready"
        ? undefined
        : threadRuleStatusLabel(status, m)
      : threadRuleStatusLabel(WAITING_STATUS[waitsFor], m),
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

const WAITING_STATUS = {
  approval: "approval",
  input: "input",
  action: "action",
  guest: "request",
} as const satisfies Record<OpenRequestKind, string>;

export function UpNextStatusIcon(props: {
  readonly entry: Pick<UpNextEntry, "thread" | "waitsFor">;
}) {
  const { thread, waitsFor } = props.entry;
  const now = minuteIso(useNowMinute());
  const waiting = waitsFor === null ? null : WAITING_STATUS[waitsFor];
  const kind =
    waiting === null
      ? resolveSidebarTabStatus([{ thread, isWoke: isWoke(thread, now) }])
      : waiting === "action"
        ? "input"
        : waiting;
  if (kind === null) return <ListIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  const status = sidebarTabStatus(kind);
  return <AppIcon slot={status.slot} className={cn("size-3.5", status.className)} />;
}
