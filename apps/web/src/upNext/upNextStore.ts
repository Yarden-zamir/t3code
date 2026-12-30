/**
 * Fork: the Up next state of this window. `UpNextController` works out the list and publishes it
 * here. The sidebar queue, the line under the composer and the next key read it, so none of them
 * depends on the sidebar being there. `upNextMove` decides where each of them goes.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  UP_NEXT_SECOND_PRESS_MS,
  type UpNextEntry,
  nextOf,
  upNextMove,
  type UpNextReason,
  type UpNextStop,
  type UpNextThread,
} from "@t3tools/client-runtime/fork/upNext";
import {
  belowCursor,
  followRound,
  moveInRound,
  movePick,
  NEW_ROUND,
  type UpNextRound,
} from "@t3tools/client-runtime/fork/upNextRound";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UpNextTabs } from "@t3tools/contracts/forkUpNext";
import { create } from "zustand";

import {
  type DraftId,
  useComposerDraftStore,
  useUnsentDraftKeysStore,
} from "../composerDraftStore";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isInSideChatPane } from "../lib/sideChatPane";
import { runKeybindingCommand } from "../shortcuts/commandRunner";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentThreadDetails } from "../state/threads";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { matchesNextKey } from "./nextKey";

/** The open thread, or the listed thread that stands for an open helper thread. */
export type UpNextOpenThread = Pick<UpNextEntry, "key" | "thread" | "waitsFor" | "event"> & {
  /** It was in the list when it was opened, so "Later" makes sense for it. */
  readonly fromList: boolean;
};

export interface UpNextSnapshot {
  /** What wants the user, without the open thread, from below the open one around to it. */
  readonly entries: ReadonlyArray<UpNextEntry>;
  /** The keys of the list in the order of the rules, with the open one while it needs the user. */
  readonly waiting: ReadonlyArray<string>;
  readonly tabs: UpNextTabs;
  /** The thread of the route, also a helper thread, or the draft. */
  readonly route: ScopedThreadRef | DraftId | null;
  readonly routeKey: string | null;
  readonly open: UpNextOpenThread | null;
  /** False while the thread of the route, or what it asks, still loads. */
  readonly isKnown: boolean;
  readonly threads: ReadonlyMap<string, UpNextThread>;
  /** False once a thread is settled, snoozed or hidden. It then leaves the round. */
  readonly isListed: (key: string) => boolean;
  /** Whether the open tab shows the thread. Always true without tabs, or with all as one list. */
  readonly isInOpenTab: (key: string) => boolean;
  readonly canQueue: (key: string) => boolean;
  /** All pinned threads, when a pin puts a thread first. */
  readonly pinned: ReadonlySet<string>;
  /** The tab whose page shows the thread. One value for all that the open tab shows. */
  readonly groupOf: (key: string) => string;
  /** The rules as text: other rules make another order. */
  readonly rules: string;
  readonly tabNames: ReadonlyMap<string, string>;
  readonly workingCount: number;
  /** The clock that woke the snoozed threads. */
  readonly now: string;
  /** The entries that offline machines would add. */
  readonly offline: ReadonlyArray<UpNextEntry>;
  /** The names of projects and machines, by `environmentId:projectId` and by environment id. */
  readonly names: ReadonlyMap<string, string>;
  readonly navigate: (ref: ScopedThreadRef) => void;
}

interface UpNextState {
  readonly snapshot: UpNextSnapshot | null;
  readonly round: UpNextRound;
  /** The threads that the user put first, the newest first, until opened or no longer eligible. */
  readonly queued: ReadonlySet<string>;
  /**
   * What the next key said when it stayed. A second press counts only for the same visit, the same
   * request and the same stop, which `for` names.
   */
  readonly stop: { readonly stop: UpNextStop; readonly for: string; readonly at: number } | null;
  /**
   * The thread with an unsent message that the next key opened, until the user does something in it.
   * The key goes on from there: going through the list must not send what is half written.
   */
  readonly passingDraft: string | null;
  /** See `leaveUpNext`. */
  readonly leaving: ReadonlySet<string>;
}

export const useUpNextStore = create<UpNextState>(() => ({
  snapshot: null,
  round: NEW_ROUND,
  queued: new Set(),
  stop: null,
  passingDraft: null,
  leaving: new Set(),
}));

const { getState, setState } = useUpNextStore;

/** A reason from the main window itself names no thread. A click on the line is a press too. */
type FromHere =
  | { readonly kind: "press" }
  | { readonly kind: "parked"; readonly keys: ReadonlySet<string> }
  | { readonly kind: "later"; readonly key: string };

let visit = 0;
let keyRepeats = false;

export const readUpNext = () => getState().snapshot;

/** The next thread, or null at the end. */
export const upNextThread = ({ entries }: Pick<UpNextSnapshot, "entries">) => nextOf(entries);

const stopKey = (stop: UpNextStop, snapshot: UpNextSnapshot) =>
  JSON.stringify([visit, snapshot.open?.event, stop]);

/** The stop that a second press would confirm now. */
export function currentUpNextStop(state: UpNextState): UpNextStop | null {
  const { snapshot, stop } = state;
  if (snapshot === null || stop === null) return null;
  const to = upNextMove({ kind: "press", confirms: false, from: snapshot.routeKey }, snapshot);
  const now = to.kind === "stay" ? to.stop : null;
  return now !== null && stop.for === stopKey(now, snapshot) ? stop.stop : null;
}

/** The one way from the open thread to the next one. */
export function goOn(reason: FromHere | Extract<UpNextReason, { kind: "sent" }>) {
  const state = getState();
  const { snapshot, stop } = state;
  if (snapshot === null || (reason.kind === "press" && keyRepeats)) return;
  const at = performance.now();
  // "Later" can confirm the stop too, because it only goes on.
  const canConfirm = reason.kind === "press" || reason.kind === "later";
  const pending = canConfirm ? currentUpNextStop(state) : null;
  if (stop !== null && pending !== null && at - stop.at < UP_NEXT_SECOND_PRESS_MS) {
    return setState({ stop: { ...stop, at } });
  }
  const from = snapshot.routeKey;
  const to = upNextMove(
    reason.kind === "press" || pending !== null
      ? { kind: "press", confirms: pending !== null, from }
      : { from, ...reason },
    snapshot,
  );
  const stays = to.kind === "stay" ? to.stop : null;
  setState({ stop: stays === null ? null : { stop: stays, for: stopKey(stays, snapshot), at } });
  if (to.kind === "thread") {
    const hasDraft = useUnsentDraftKeysStore.getState().keys.has(to.key);
    openUpNextEntry(to.key);
    setState({ passingDraft: hasDraft ? to.key : null });
  } else if (to.kind === "newThread") runKeybindingCommand("chat.newLocal");
}

/** These threads give up their place as soon as they no longer wait, not only in the next round. */
export const leaveUpNext = (keys: ReadonlyArray<string>) => setState({ leaving: new Set(keys) });

export function makeThreadNext(key: string): boolean {
  const { snapshot, queued } = getState();
  if (!snapshot?.canQueue(key)) return false;
  setState({ queued: new Set([key, ...queued]), stop: null });
  return true;
}

/** Puts a thread where another one is, until the round ends. */
export function moveInUpNext(key: string, over: string): void {
  const { snapshot, ...state } = getState();
  if (snapshot === null) return;
  const round = moveInRound(state.round, key, over);
  // Picks stand below the cursor, whatever tab is open.
  const moved = belowCursor(round, snapshot.entries);
  const queued = movePick(
    state.queued,
    moved.map((entry) => entry.key),
    key,
  );
  const entries = moved.map((entry) => ({ ...entry, queued: queued.has(entry.key) }));
  setState({ round, queued });
  // Picks and pins keep their places above what the user moved.
  publishUpNext({ ...snapshot, entries });
}

function openUpNextEntry(key: string): void {
  const { snapshot } = getState();
  const thread = snapshot?.threads.get(key);
  if (!snapshot || !thread) return;
  useThreadSelectionStore.getState().clearSelection();
  snapshot.navigate(scopeThreadRef(thread.environmentId, thread.id));
}

export function publishUpNext(snapshot: UpNextSnapshot): void {
  const state = getState();
  if (snapshot.routeKey !== state.snapshot?.routeKey) visit += 1;
  const queued = new Set([...state.queued].filter(snapshot.canQueue));
  const round = followRound(state.round, {
    ...snapshot,
    openKey: snapshot.open?.key ?? null,
    picks: queued,
    isListed: (key) => snapshot.isListed(key) && !state.leaving.has(key),
  });
  const leaving = new Set(round.order.filter((key) => state.leaving.has(key)));
  setState({
    round,
    leaving: leaving.size === state.leaving.size ? state.leaving : leaving,
    queued: queued.size === state.queued.size ? state.queued : queued,
    snapshot: { ...snapshot, entries: belowCursor(round, snapshot.entries, snapshot.isInOpenTab) },
  });
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt"]);
/** They only move the focus, for example to a notification. */
const FOCUS_KEYS = new Set(["Tab", "F6"]);
const beforeInput = new Set<() => void>();
/** Runs `run` before a key or a click counts: a swipe shows a tab a moment before it is open. */
export function beforeUpNextInput(run: () => void): () => void {
  beforeInput.add(run);
  return () => void beforeInput.delete(run);
}

/** These change the text, while other shortcuts only open something, such as the command palette. */
const EDIT_KEYS = new Set(["v", "x", "y", "z"]);

/** Whether a key or a click is work on the open thread, not on a menu or another part of the app. */
export function worksInThread(event: KeyboardEvent | PointerEvent): boolean {
  const { target } = event;
  if (!(target instanceof Element) || !target.closest("[data-chat-column]")) return false;
  if (isInSideChatPane(target)) return false;
  if (target.closest("[data-up-next-line], [data-chat-header]")) return false;
  if (!(event instanceof KeyboardEvent)) return true;
  if (MODIFIER_KEYS.has(event.key) || FOCUS_KEYS.has(event.key) || event.key === "Escape")
    return false;
  if (event.metaKey || event.ctrlKey) return EDIT_KEYS.has(event.key.toLowerCase());
  return !isNextKey(event);
}

/** Sees each key and click first: a held key is no second press, and typing ends a stop. */
export function observeUpNextInput(event: KeyboardEvent | PointerEvent): void {
  keyRepeats = event instanceof KeyboardEvent && event.type === "keydown" && event.repeat;
  if (event.type === "keyup") return;
  for (const run of beforeInput) run();
  // Until the user works in the thread, the next key must not send its draft.
  if (getState().passingDraft !== null && worksInThread(event)) setState({ passingDraft: null });
  const types = event instanceof KeyboardEvent && event.key.length === 1;
  if (types && !event.metaKey && !event.ctrlKey && getState().stop !== null) {
    setState({ stop: null });
  }
}

/**
 * Called when a message starts to leave the thread `threadKey` with the intent to go on. `answers` is the
 * request that it answers. Call the result once it left: the user goes on if this thread still is in
 * the main window since then. Null while Up next is off.
 */
export function goOnAfterSend(
  threadKey: string,
  answers: string | null = null,
): (() => void) | null {
  const { snapshot } = getState();
  if (snapshot === null) return null;
  const sentIn = visit;
  // A new thread shows as its draft until the send opens it. No side chat is beside it yet.
  const isDraft = typeof snapshot.route === "string";
  const from = isDraft ? snapshot.routeKey : threadKey;
  let isUsed = false;
  return () => {
    // Once: the user may have begun something else in the thread before the server answers.
    if (isUsed || sentIn !== visit) return;
    isUsed = true;
    goOn({ kind: "sent", answers, from });
  };
}

/** Whether a message that leaves the open thread now takes the user to another one. */
export function wouldGoOnAfterSend(): boolean {
  const { snapshot } = getState();
  if (snapshot === null) return false;
  const reason = { kind: "sent", answers: null, from: snapshot.routeKey } as const;
  return upNextMove(reason, snapshot).kind === "thread";
}

export function isNextKey(event: KeyboardEvent): boolean {
  const { open, route, routeKey } = readUpNext() ?? {};
  const keybindings = appAtomRegistry.get(primaryServerKeybindingsAtom);
  const context = {
    isRunning: open?.thread.runtime?.status === "running",
    sendShortcut: getClientSettings().sendShortcut,
    prompt: "",
    hasQueue:
      typeof route === "object" &&
      route !== null &&
      appAtomRegistry.get(environmentThreadDetails.queuedCountAtom(route)) > 0,
  };
  if (matchesNextKey(event, keybindings, context)) return true;
  if (!route || getState().passingDraft !== routeKey) return false;
  // With something in the composer another key can be the one that goes on.
  const prompt = useComposerDraftStore.getState().getComposerDraft(route)?.prompt ?? "";
  return matchesNextKey(event, keybindings, { ...context, prompt, hasContent: true });
}
