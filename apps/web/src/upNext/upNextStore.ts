/**
 * Fork: the Up next state of this window. `UpNextController` works out the list and publishes it
 * here. The sidebar queue, the line under the composer and the next key read it, so none of them
 * depends on the sidebar being there. The state itself is `createUpNext`, which the phone has too.
 */
import type { UpNextReason } from "@t3tools/client-runtime/fork/upNext";
import {
  createUpNext,
  EMPTY_UP_NEXT,
  type UpNextFromHere,
  type UpNextSnapshot as Snapshot,
  type UpNextState,
} from "@t3tools/client-runtime/fork/upNextState";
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

export { type UpNextOpenThread, upNextThread } from "@t3tools/client-runtime/fork/upNextState";

export type UpNextSnapshot = Snapshot<DraftId>;

export const useUpNextStore = create<UpNextState<DraftId>>(() => EMPTY_UP_NEXT);

const { getState, setState } = useUpNextStore;

const upNext = createUpNext<DraftId>({
  store: useUpNextStore,
  hasDraft: (key) => useUnsentDraftKeysStore.getState().keys.has(key),
  openNewThread: () => runKeybindingCommand("chat.newLocal"),
  beforeOpen: () => useThreadSelectionStore.getState().clearSelection(),
});

export const {
  currentUpNextStop,
  goOnAfterSend,
  leaveUpNext,
  makeThreadNext,
  moveInUpNext,
  publishUpNext,
  readUpNext,
} = upNext;

let keyRepeats = false;

/** The one way from the open thread to the next one. A held key is no second press. */
export function goOn(reason: UpNextFromHere | Extract<UpNextReason, { kind: "sent" }>) {
  if (reason.kind !== "press" || !keyRepeats) upNext.goOn(reason);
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
  // The next key can be bound to a chord that edits text.
  if (isNextKey(event)) return false;
  return !(event.metaKey || event.ctrlKey) || EDIT_KEYS.has(event.key.toLowerCase());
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

/** Whether the key is the next key. `sends` asks for the one that the line shows beside a text. */
export function isNextKey(event: KeyboardEvent, { sends = false } = {}): boolean {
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
  if (!sends && matchesNextKey(event, keybindings, context)) return true;
  if (!route || (!sends && getState().passingDraft !== routeKey)) return false;
  // With something in the composer another key can be the one that goes on.
  const prompt = useComposerDraftStore.getState().getComposerDraft(route)?.prompt ?? "";
  return matchesNextKey(event, keybindings, { ...context, prompt, hasContent: true });
}
