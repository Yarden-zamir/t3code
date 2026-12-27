/**
 * Fork: the Up next state of this window. `UpNextController` works out the list and publishes it
 * here. The sidebar section, the line under the composer and the next key read it, so none of them
 * depends on the sidebar being there.
 */
import { UP_NEXT_MARKS_MAX, type UpNextTabs } from "@t3tools/contracts/forkUpNext";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  confirmsUpNextStop,
  liveUpNextMark,
  type UpNextStop,
  type UpNextThread,
  type UpNextStep,
  type UpNextView,
  keepNext,
  upNextEvent,
  upNextStep,
} from "@t3tools/client-runtime/fork/upNext";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { runKeybindingCommand } from "../shortcuts/commandRunner";
import {
  environmentServerConfigsAtom,
  primaryServerKeybindingsAtom,
  serverEnvironment,
} from "../state/server";
import { readEnvironmentScope } from "../state/session";

/** The open thread, or the listed thread that stands for an open helper thread. */
export interface UpNextOpenThread {
  readonly key: string;
  readonly thread: UpNextThread;
  readonly asks: boolean;
  readonly wait: string;
  readonly event: string;
  /** It was in the list when it was opened, so "Later" makes sense for it. */
  readonly fromList: boolean;
}

export interface UpNextSnapshot {
  readonly view: UpNextView;
  readonly tabs: UpNextTabs;
  /** The thread of the route, also a helper thread. Null in a new thread. */
  readonly routeKey: string | null;
  readonly routeRef: ScopedThreadRef | null;
  readonly open: UpNextOpenThread | null;
  readonly threads: ReadonlyMap<string, UpNextThread>;
  readonly tabNames: ReadonlyMap<string, string>;
  readonly workingCount: number;
  /** Threads of offline machines that the list would hold, and those machines. */
  readonly offline: { readonly count: number; readonly machines: ReadonlyArray<string> };
  readonly navigate: (ref: ScopedThreadRef) => void;
}

interface UpNextState {
  readonly snapshot: UpNextSnapshot | null;
  /** The waits that the user left for later in this round. */
  readonly left: ReadonlySet<string>;
  /** What the next key said when it stayed, for the thread that was open then. */
  readonly stop: { readonly stop: UpNextStop; readonly routeKey: string | null } | null;
}

export const useUpNextStore = create<UpNextState>(() => ({
  snapshot: null,
  left: new Set(),
  stop: null,
}));

const { getState, setState } = useUpNextStore;

/** The stop that still holds: an answered request needs no "later" any more. */
export function currentUpNextStop({ snapshot, stop }: UpNextState): UpNextStop | null {
  if (snapshot === null || stop === null || stop.routeKey !== snapshot.routeKey) return null;
  return stop.stop.kind === "later" && snapshot.open?.asks !== true ? null : stop.stop;
}

let lastPressAt: number | null = null;
let keyRepeats = false;

export const readUpNext = () => getState().snapshot;

interface NextKeyState {
  readonly isDraft: boolean;
  readonly isRunning: boolean;
}

const nextKeyContext = ({ isDraft, isRunning }: NextKeyState) => ({
  composerFocus: true,
  composerEmpty: true,
  draftThreadRoute: isDraft,
  turnRunning: isRunning,
});

/** The key of "Send and go to the next thread" in the composer of a thread, as the user bound it. */
export const nextKeyLabel = (keybindings: ResolvedKeybindingsConfig, state: NextKeyState) =>
  shortcutLabelForCommand(keybindings, "composer.sendAndNextThread", {
    context: nextKeyContext(state),
  });

/** Whether the pressed key is the next key of an idle or a running thread. */
export const isNextKey = (event: KeyboardEvent) =>
  [true, false].some(
    (isRunning) =>
      resolveShortcutCommand(event, appAtomRegistry.get(primaryServerKeybindingsAtom), {
        context: nextKeyContext({ isDraft: false, isRunning }),
      }) === "composer.sendAndNextThread",
  );

/**
 * The default next key does not work while a turn runs, and a thread that asks something runs. Its
 * key is then the other send, which has nothing to send from an empty composer, so it goes on.
 */
export const alternateSendGoesOn = () =>
  nextKeyLabel(appAtomRegistry.get(primaryServerKeybindingsAtom), {
    isDraft: false,
    isRunning: true,
  }) === null;

/** Sees each key before the composer: a held key is no second press, and typing ends a stop. */
export function observeUpNextKey(event: KeyboardEvent): void {
  keyRepeats = event.repeat;
  if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) clearUpNextStop();
}

function clearUpNextStop(): void {
  lastPressAt = null;
  if (getState().stop !== null) setState({ stop: null });
}

export function openUpNextEntry(key: string): void {
  const { snapshot } = getState();
  const thread = snapshot?.threads.get(key);
  if (!snapshot || !thread) return;
  clearUpNextStop();
  snapshot.navigate(scopeThreadRef(thread.environmentId, thread.id));
}

/**
 * Where the next key goes from here, with what was left for later just now. `done` is a thread
 * that needs nothing more: it was answered, settled or left for later.
 */
function nextStep(done: boolean): UpNextStep {
  const { snapshot, left } = getState();
  if (snapshot === null) return { kind: "nothing" };
  const { view, tabs, routeKey, open } = snapshot;
  return upNextStep({
    view: keepNext(view.entries, view.next?.key ?? null, left),
    tabs,
    open: routeKey === null && !done ? null : { asks: !done && open?.asks === true },
  });
}

/** Goes to the next thread, also in another tab. */
function crossTo(step: UpNextStep): void {
  if (step.kind === "open") openUpNextEntry(step.key);
  else if (step.kind === "stop" && step.stop.kind === "tab") openUpNextEntry(step.stop.key);
}

/** After settle and snooze: the next thread, or a new one at the end. */
export function goOnFromUpNext(): void {
  const step = nextStep(true);
  if (step.kind === "open" || (step.kind === "stop" && step.stop.kind === "tab")) crossTo(step);
  else runKeybindingCommand("chat.newLocal");
}

/** After a send with the next key: the next thread, and at the end or a tab border it stays. */
export function advanceUpNextAfterSend(): void {
  const step = nextStep(true);
  if (step.kind === "open") return openUpNextEntry(step.key);
  if (step.kind !== "stop" || step.stop.kind !== "tab") return;
  // The send was the first press.
  lastPressAt = performance.now();
  showStop(step.stop);
}

// The question that the user answers with the next key. Its thread goes on when the answer counts.
let answering: UpNextOpenThread | null = null;

/** Whether the submission that starts now came from the next key, for a thread that asks. */
export function goOnAfterAnswer(goesOn: boolean): void {
  const open = getState().snapshot?.open ?? null;
  answering = goesOn && open?.asks === true ? open : null;
}

export function publishUpNext(snapshot: UpNextSnapshot): void {
  setState({ snapshot });
  if (answering === null) return;
  const { open } = snapshot;
  if (open?.key === answering.key && open.asks) return;
  const answered = open?.key === answering.key;
  answering = null;
  if (answered) advanceUpNextAfterSend();
}

function showStop(stop: UpNextStop): void {
  setState({ stop: { stop, routeKey: getState().snapshot?.routeKey ?? null } });
}

/** Leaves the open thread for later: the bottom of the list, then the next thread. */
export function leaveForLater(): void {
  const open = getState().snapshot?.open;
  if (!open) return;
  setState(({ left }) => ({ left: new Set(left).add(open.wait) }));
  placeAtBottom(open);
  const step = nextStep(true);
  if (step.kind === "stop" && step.stop.kind !== "tab") showStop(step.stop);
  else crossTo(step);
}

/** The next key with an empty composer. */
export function pressUpNext(): void {
  if (getState().snapshot === null || keyRepeats) return;
  const shown = currentUpNextStop(getState());
  const now = performance.now();
  const confirms = confirmsUpNextStop(lastPressAt, now);
  lastPressAt = now;
  if (shown === null) {
    const step = nextStep(false);
    if (step.kind === "open") openUpNextEntry(step.key);
    else if (step.kind === "stop") showStop(step.stop);
    return;
  }
  if (!confirms) return;
  switch (shown.kind) {
    case "later":
      return leaveForLater();
    case "tab":
      return openUpNextEntry(shown.key);
    case "again":
      setState({ left: new Set(), stop: null });
      return crossTo(nextStep(true));
    case "newThread":
      clearUpNextStop();
      runKeybindingCommand("chat.newLocal");
  }
}

const notify = (title: string, description: string) =>
  void getMessages().then((m) =>
    toastManager.add({ type: "error", title: m(title), description: m(description) }),
  );

/** Marks the thread on its server. The write also removes the used-up marks of that server. */
function placeAtBottom({ thread, event }: UpNextOpenThread): void {
  const { environmentId, id } = thread;
  if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
    return notify(msg("Up next not changed"), msg("This connection cannot change settings."));
  }
  const marks = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)
    ?.settings.upNextMarks;
  const threads = getState().snapshot?.threads;
  const now = new Date().toISOString();
  const usedUp = Object.entries(marks ?? {}).flatMap(([threadId, mark]) => {
    // A thread that this client does not hold can be an older one: its mark stays.
    const marked = threads?.get(`${environmentId}:${threadId}`);
    if (threadId === id || marked === undefined) return [];
    return liveUpNextMark(mark, marked, upNextEvent(marked, [], now)) === null ? [threadId] : [];
  });
  const others = Object.keys(marks ?? {}).filter((threadId) => threadId !== id).length;
  if (others - usedUp.length >= UP_NEXT_MARKS_MAX) {
    return notify(
      msg("Up next is full"),
      msg("Open or remove some of the threads that you placed by hand first."),
    );
  }
  const patch: ServerSettingsPatch["upNextMarks"] = {
    ...Object.fromEntries(usedUp.map((threadId) => [threadId, null])),
    [id]: { place: "bottom", placedAt: 0, order: 0, event },
  };
  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
    environmentId,
    input: { patch: { upNextMarks: patch } },
  }).then((result) => {
    if (result._tag === "Success") return;
    notify(msg("Up next not changed"), msg("Try reconnecting and saving again."));
  });
}
