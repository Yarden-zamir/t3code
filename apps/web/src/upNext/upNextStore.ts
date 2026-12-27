/**
 * Fork: the Up next state of this window. `UpNextController` works out the list and publishes it
 * here. The sidebar section, the line under the composer and the next key read it, so none of them
 * depends on the sidebar being there. `upNextMove` decides where each of them goes.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  UP_NEXT_SECOND_PRESS_MS,
  type UpNextEntry,
  type UpNextLeft,
  type UpNextMove,
  upNextMove,
  type UpNextReason,
  type UpNextStop,
  type UpNextThread,
  type UpNextView,
} from "@t3tools/client-runtime/fork/upNext";
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { UpNextPlaceError, type UpNextTabs } from "@t3tools/contracts/forkUpNext";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { DraftId } from "../composerDraftStore";
import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { getClientSettings } from "../hooks/useSettings";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { runKeybindingCommand } from "../shortcuts/commandRunner";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useThreadSelectionStore } from "../threadSelectionStore";

/** The open thread, or the listed thread that stands for an open helper thread. */
export type UpNextOpenThread = Pick<UpNextEntry, "key" | "thread" | "asks" | "event"> & {
  /** It was in the list when it was opened, so "Later" makes sense for it. */
  readonly fromList: boolean;
};

export interface UpNextSnapshot {
  readonly view: UpNextView;
  readonly tabs: UpNextTabs;
  /** The thread of the route, also a helper thread, or the draft. */
  readonly route: ScopedThreadRef | DraftId | null;
  readonly routeKey: string | null;
  readonly open: UpNextOpenThread | null;
  readonly threads: ReadonlyMap<string, UpNextThread>;
  readonly tabNames: ReadonlyMap<string, string>;
  readonly workingCount: number;
  /** The entries that offline machines would add. */
  readonly offline: ReadonlyArray<UpNextEntry>;
  /** The names of projects and machines, by `environmentId:projectId` and by environment id. */
  readonly names: ReadonlyMap<string, string>;
  readonly navigate: (ref: ScopedThreadRef) => void;
}

interface UpNextState {
  readonly snapshot: UpNextSnapshot | null;
  readonly left: UpNextLeft;
  /**
   * What the next key said when it stayed. A second press counts only for the same visit, the same
   * request and the same stop, which `for` names.
   */
  readonly stop: { readonly stop: UpNextStop; readonly for: string; readonly at: number } | null;
}

export const useUpNextStore = create<UpNextState>(() => ({
  snapshot: null,
  left: new Map(),
  stop: null,
}));

const { getState, setState } = useUpNextStore;

let visit = 0;
let keyRepeats = false;
let lastInputWasNextKey = false;

export const readUpNext = () => getState().snapshot;

const moveFor = (reason: UpNextReason, state: UpNextState): UpNextMove | null =>
  state.snapshot === null ? null : upNextMove(reason, { ...state.snapshot, left: state.left });

const stopKey = (stop: UpNextStop, snapshot: UpNextSnapshot) =>
  JSON.stringify([visit, snapshot.open?.event, stop]);

/** The stop that a second press would confirm now. */
export function currentUpNextStop(state: UpNextState): UpNextStop | null {
  const { snapshot, stop } = state;
  if (snapshot === null || stop === null) return null;
  const to = moveFor({ kind: "press", confirms: false }, state)?.to;
  const now = to?.kind === "stay" ? to.stop : null;
  return now !== null && stop.for === stopKey(now, snapshot) ? stop.stop : null;
}

/** The one way from the open thread to the next one. A click on the line is a press too. */
export function goOn(
  reason: { readonly kind: "press" } | Exclude<UpNextReason, { kind: "press" }>,
) {
  const state = getState();
  const { snapshot, stop } = state;
  if (snapshot === null || (reason.kind === "press" && keyRepeats)) return;
  const at = performance.now();
  const pending = reason.kind === "press" ? currentUpNextStop(state) : null;
  if (stop !== null && pending !== null && at - stop.at < UP_NEXT_SECOND_PRESS_MS) {
    return setState({ stop: { ...stop, at } });
  }
  const move = moveFor(
    reason.kind === "press" ? { kind: "press", confirms: pending !== null } : reason,
    state,
  );
  if (move === null) return;
  if (snapshot.open !== null && move.left !== state.left && move.left.has(snapshot.open.key)) {
    placeAtBottom(snapshot.open);
  }
  const { to } = move;
  const stays = to.kind === "stay" ? to.stop : null;
  setState({
    left: move.left,
    stop: stays === null ? null : { stop: stays, for: stopKey(stays, snapshot), at },
  });
  if (to.kind === "thread") openUpNextEntry(to.key);
  else if (to.kind === "newThread") runKeybindingCommand("chat.newLocal");
}

function openUpNextEntry(key: string): void {
  const { snapshot } = getState();
  const thread = snapshot?.threads.get(key);
  if (!snapshot || !thread) return;
  useThreadSelectionStore.getState().clearSelection();
  snapshot.navigate(scopeThreadRef(thread.environmentId, thread.id));
}

export function publishUpNext(snapshot: UpNextSnapshot): void {
  if (snapshot.routeKey === getState().snapshot?.routeKey) return setState({ snapshot });
  visit += 1;
  // Each visit asks again, also after "Later".
  const left = new Map(getState().left);
  left.delete(snapshot.open?.key ?? "");
  setState({ snapshot, left });
}

/** Sees each key and click first: a held key is no second press, and typing ends a stop. */
export function observeUpNextInput(event: KeyboardEvent | PointerEvent): void {
  keyRepeats = event instanceof KeyboardEvent && event.type === "keydown" && event.repeat;
  if (event.type === "keyup") return;
  lastInputWasNextKey = event instanceof KeyboardEvent && isNextKey(event);
  const types = event instanceof KeyboardEvent && event.key.length === 1;
  if (types && !event.metaKey && !event.ctrlKey && getState().stop !== null) {
    setState({ stop: null });
  }
}

/**
 * Called when an answer starts to leave. The result says whether the next key sent it. If so, call
 * it once the server took the answer: the user goes on, if they are still there.
 */
export function answerSentByNextKey(requestId: string): (() => void) | null {
  if (!lastInputWasNextKey || getState().snapshot === null) return null;
  const sentIn = visit;
  return () => {
    if (sentIn === visit) goOn({ kind: "answered", requestId });
  };
}

const NEXT = "composer.sendAndNextThread";

/** The context of an empty composer. A new thread uses the key too, whatever its `when` says. */
const nextKeyContext = (isRunning: boolean) => ({
  composerFocus: true,
  composerEmpty: true,
  draftThreadRoute: false,
  turnRunning: isRunning,
  composerRequiresModifier: composerRequiresModifier(getClientSettings().sendShortcut, ""),
});

/**
 * The key that goes on from the open thread, as the user bound it. The default key does not work
 * while a turn runs, and a thread that asks something runs. From an empty composer the same key
 * then goes on too, because its other send has nothing to send.
 */
const nextKeyRuns = (keybindings: ResolvedKeybindingsConfig, isRunning: boolean) =>
  isRunning &&
  shortcutLabelForCommand(keybindings, NEXT, { context: nextKeyContext(true) }) !== null;

export const nextKeyLabel = (keybindings: ResolvedKeybindingsConfig, isRunning: boolean) =>
  shortcutLabelForCommand(keybindings, NEXT, {
    context: nextKeyContext(nextKeyRuns(keybindings, isRunning)),
  });

export function isNextKey(event: KeyboardEvent): boolean {
  const keybindings = appAtomRegistry.get(primaryServerKeybindingsAtom);
  const isRunning = readUpNext()?.open?.thread.runtime?.status === "running";
  const context = nextKeyContext(nextKeyRuns(keybindings, isRunning));
  return resolveShortcutCommand(event, keybindings, { context }) === NEXT;
}

const isPlaceError = Schema.is(UpNextPlaceError);

const placeUpNext = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:up-next:place",
  tag: WS_METHODS.upNextPlace,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});

/** Saves the place on the server of the thread, which also cleans up its used-up marks. */
function placeAtBottom({ thread, event }: UpNextOpenThread): void {
  void runAtomCommand(appAtomRegistry, placeUpNext, {
    environmentId: thread.environmentId,
    input: { threadId: thread.id, place: "bottom", event },
  }).then(async (result) => {
    if (result._tag === "Success") return;
    const error = squashAtomCommandFailure(result);
    const isFull = isPlaceError(error) && error.reason === "full";
    const m = await getMessages();
    toastManager.add({
      type: "error",
      title: isFull ? m(msg("Up next is full")) : m(msg("Up next not changed")),
      description: isFull
        ? m(msg("Open or remove some of the threads that you placed by hand first."))
        : m(msg("Try reconnecting and saving again.")),
    });
  });
}
