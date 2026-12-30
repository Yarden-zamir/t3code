/** Fork: whether read and unread mean nothing on this device, because Up next runs on decisions. */
import { NEVER_VISITED } from "@t3tools/client-runtime/fork/upNext";
import {
  forkEffectiveSnoozed,
  terminalThreadStatusLabel,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { createContext, use } from "react";

import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import type { SidebarThreadSummary } from "../types";

const select = (settings: ClientSettings) => settings.upNextEnabled && settings.upNextIgnoresRead;

export const useIgnoresRead = () => useClientSettings(select);
export const readIgnoresRead = () => select(getClientSettings());

/**
 * What a status label reads of the visit and the terminal. Without read and unread it has no visit,
 * which keeps every failure, and no end of a program that went well, so it never says Completed.
 */
export function useLabelFacts(
  thread: Pick<SidebarThreadSummary, "terminal">,
  lastVisitedAt: string | undefined,
) {
  const { terminal } = thread;
  if (!useIgnoresRead()) return { lastVisitedAt, terminal };
  const endedWell = terminalThreadStatusLabel(terminal, undefined) === "Completed";
  return {
    lastVisitedAt: undefined,
    terminal: terminal && endedWell ? { ...terminal, attention: null } : terminal,
  };
}

/** Whether threads can be marked read and unread. */
export const hasReadState = () => !readIgnoresRead();

/** The list reads the setting once for all of its rows. */
export const IgnoresRead = createContext(false);

interface RowStatus {
  readonly isUnread: boolean;
  readonly isWoke: boolean;
  readonly topStatus: { readonly icon: string } | null;
}

/**
 * The status of a thread row from `resolveSidebarThreadStatus`. Without read and unread, a failure
 * stays one until the user decides, no row steps back, and none says Done, because every finished
 * thread is. "Woke" stays a notice that a look or its button dismisses.
 */
export function withoutRead<Status extends RowStatus, Gt>(
  ignoresRead: boolean,
  resolve: (
    thread: SidebarThreadSummary,
    visitedAt: string | undefined,
    wokeAt: string | null,
    gt: Gt,
  ) => Status,
  thread: SidebarThreadSummary,
  visitedAt: string | undefined,
  wokeAt: string | null,
  gt: Gt,
): Status & { readonly showsUnread: boolean } {
  const seen = resolve(thread, visitedAt, wokeAt, gt);
  const isParked =
    thread.settledOverride === "settled" ||
    forkEffectiveSnoozed(thread, { now: new Date().toISOString() });
  if (!ignoresRead || isParked) return { ...seen, showsUnread: seen.isUnread };
  const status = resolve(thread, NEVER_VISITED, seen.isWoke ? wokeAt : null, gt);
  const topStatus = status.topStatus?.icon === "done" ? null : status.topStatus;
  return { ...status, topStatus, isUnread: true, showsUnread: false };
}

export const useRowStatus = <Status extends RowStatus, Gt>(
  ...args: Parameters<typeof withoutRead<Status, Gt>> extends [boolean, ...infer Rest]
    ? Rest
    : never
) => withoutRead<Status, Gt>(use(IgnoresRead), ...args);
