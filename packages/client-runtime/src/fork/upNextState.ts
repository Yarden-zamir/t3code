/**
 * Fork: the Up next state of one client. The client works out a snapshot of the list
 * (`buildUpNextSnapshot`) and publishes it here. Its list, its buttons and its keys read the state,
 * and `goOn` is the one way from the open thread to the next one.
 */
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UpNextTabs } from "@t3tools/contracts/forkUpNext";

import { scopeThreadRef } from "../environment/scoped.ts";
import {
  UP_NEXT_SECOND_PRESS_MS,
  type UpNextEntry,
  nextOf,
  upNextMove,
  type UpNextReason,
  type UpNextStop,
  type UpNextThread,
} from "./upNext.ts";
import {
  belowCursor,
  followRound,
  moveInRound,
  movePick,
  NEW_ROUND,
  type UpNextRound,
} from "./upNextRound.ts";

/** The open thread, or the listed thread that stands for an open helper thread. */
export type UpNextOpenThread = Pick<UpNextEntry, "key" | "thread" | "waitsFor" | "event"> & {
  /** It was in the list when it was opened, so "Later" makes sense for it. */
  readonly fromList: boolean;
};

/** `Draft` is how the client names a new thread that has no message yet. */
export interface UpNextSnapshot<Draft extends string = never> {
  /** What wants the user, without the open thread, from below the open one around to it. */
  readonly entries: ReadonlyArray<UpNextEntry>;
  /** The keys of the list in the order of the rules, with the open one while it needs the user. */
  readonly waiting: ReadonlyArray<string>;
  readonly tabs: UpNextTabs;
  /** The thread of the route, also a helper thread, or the draft. */
  readonly route: ScopedThreadRef | Draft | null;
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

export interface UpNextState<Draft extends string = never> {
  readonly snapshot: UpNextSnapshot<Draft> | null;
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

export const EMPTY_UP_NEXT: UpNextState = {
  snapshot: null,
  round: NEW_ROUND,
  queued: new Set(),
  stop: null,
  passingDraft: null,
  leaving: new Set(),
};

/** A reason from the main window itself names no thread. A click on the line is a press too. */
export type UpNextFromHere =
  | { readonly kind: "press" }
  | { readonly kind: "parked"; readonly keys: ReadonlySet<string> }
  | { readonly kind: "later"; readonly key: string };

/** The next thread, or null at the end. */
export const upNextThread = ({ entries }: Pick<UpNextSnapshot, "entries">) => nextOf(entries);

export function createUpNext<Draft extends string = never>(client: {
  readonly store: {
    readonly getState: () => UpNextState<Draft>;
    readonly setState: (patch: Partial<UpNextState<Draft>>) => void;
  };
  readonly hasDraft: (key: string) => boolean;
  readonly openNewThread: () => void;
  /** Runs before the next thread opens. */
  readonly beforeOpen?: () => void;
}) {
  const { getState, setState } = client.store;
  let visit = 0;

  const stopKey = (stop: UpNextStop, snapshot: UpNextSnapshot<Draft>) =>
    JSON.stringify([visit, snapshot.open?.event, stop]);

  /** The stop that a second press would confirm now. */
  function currentUpNextStop(state: UpNextState<Draft>): UpNextStop | null {
    const { snapshot, stop } = state;
    if (snapshot === null || stop === null) return null;
    const to = upNextMove({ kind: "press", confirms: false, from: snapshot.routeKey }, snapshot);
    const now = to.kind === "stay" ? to.stop : null;
    return now !== null && stop.for === stopKey(now, snapshot) ? stop.stop : null;
  }

  function openUpNextEntry(key: string): void {
    const { snapshot } = getState();
    const thread = snapshot?.threads.get(key);
    if (!snapshot || !thread) return;
    client.beforeOpen?.();
    snapshot.navigate(scopeThreadRef(thread.environmentId, thread.id));
  }

  /** The one way from the open thread to the next one. */
  function goOn(reason: UpNextFromHere | Extract<UpNextReason, { kind: "sent" }>): void {
    const state = getState();
    const { snapshot, stop } = state;
    if (snapshot === null) return;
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
      const hasDraft = client.hasDraft(to.key);
      openUpNextEntry(to.key);
      setState({ passingDraft: hasDraft ? to.key : null });
    } else if (to.kind === "newThread") client.openNewThread();
  }

  /** These threads give up their place as soon as they no longer wait, not only in the next round. */
  const leaveUpNext = (keys: ReadonlyArray<string>) => setState({ leaving: new Set(keys) });

  function makeThreadNext(key: string): boolean {
    const { snapshot, queued } = getState();
    if (!snapshot?.canQueue(key)) return false;
    setState({ queued: new Set([key, ...queued]), stop: null });
    return true;
  }

  function publishUpNext(snapshot: UpNextSnapshot<Draft>): void {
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
      snapshot: {
        ...snapshot,
        entries: belowCursor(round, snapshot.entries, snapshot.isInOpenTab),
      },
    });
  }

  /** Puts a thread where another one is, until the round ends. */
  function moveInUpNext(key: string, over: string): void {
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

  /**
   * Called when a message starts to leave the thread or the draft `threadKey` with the intent to go
   * on. `answers` is the request that it answers. Call the result once it left: the user goes on if
   * this thread still is in the main window since then. Null while Up next is off.
   */
  function goOnAfterSend(threadKey: string, answers: string | null = null): (() => void) | null {
    const { snapshot } = getState();
    if (snapshot === null) return null;
    const sentIn = visit;
    let isUsed = false;
    return () => {
      // Once: the user may have begun something else in the thread before the server answers.
      if (isUsed || sentIn !== visit) return;
      isUsed = true;
      goOn({ kind: "sent", answers, from: threadKey });
    };
  }

  return {
    currentUpNextStop,
    goOn,
    goOnAfterSend,
    leaveUpNext,
    makeThreadNext,
    moveInUpNext,
    publishUpNext,
    readUpNext: () => getState().snapshot,
  };
}
