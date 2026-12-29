/** Fork: the parts that the sidebar queue and the line under the composer share. */
import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { OpenRequestKind } from "@t3tools/client-runtime/fork/openRequests";
import {
  NEVER_VISITED,
  outlastsVisits,
  type UpNextEntry,
} from "@t3tools/client-runtime/fork/upNext";
import { isWoke } from "@t3tools/client-runtime/fork/threadRules";
import { resolveSidebarTabStatus } from "@t3tools/client-runtime/state/sidebarTabs";
import * as Atom from "effect/reactivity/Atom";
import { ListIcon } from "lucide-react";

import { AppIcon } from "../components/AppIcon";
import { sidebarTabStatus } from "../components/sidebar/sidebarTabStatus";
import { useClientSettings } from "../hooks/useSettings";
import { useNowMinute } from "../hooks/useNowMinute";
import { useComposerDraftStore } from "../composerDraftStore";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentThreadDetails } from "../state/threads";
import { nextKeyLabel } from "./nextKey";
import { useUpNextStore } from "./upNextStore";
import { useIgnoresRead } from "./ignoresRead";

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
  const ignoresRead = useIgnoresRead() && outlastsVisits(thread);
  const shown = ignoresRead ? { ...thread, lastVisitedAt: NEVER_VISITED } : thread;
  const status = resolveSidebarTabStatus([{ thread: shown, isWoke: isWoke(thread, now) }]);
  const kind =
    waiting === null
      ? ignoresRead && status === "done"
        ? null
        : status
      : waiting === "action"
        ? "input"
        : waiting;
  if (kind === null) return <ListIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  const { slot, className } = sidebarTabStatus(kind);
  return <AppIcon slot={slot} className={cn("size-3.5", className)} />;
}
