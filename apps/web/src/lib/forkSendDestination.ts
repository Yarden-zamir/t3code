/**
 * Fork: where a message goes. It is taken when the user sends, watched during every wait, and
 * compared before the message leaves. A path that reads one part of it alone misses the others.
 */
import type {
  ComposerThreadTarget,
  DraftId,
  DraftSessionState,
  DraftThreadState,
} from "../composerDraftStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { draftMoved } from "./draftWorkspaceDefaults";

const readDraft = (draftId: DraftId) => useComposerDraftStore.getState().getDraftSession(draftId);

/** Whether the user chose another destination than `from`. The draft holds all parts of it. */
function isElsewhere(from: DraftThreadState, now: DraftThreadState | null): boolean {
  if (now === null) return false;
  const isNewWorktree = from.envMode === "worktree" && from.worktreePath === null;
  return (
    now.environmentId !== from.environmentId ||
    now.projectId !== from.projectId ||
    now.worktreePath !== from.worktreePath ||
    // Project defaults that load late set these two without `workspaceExplicit`.
    (now.workspaceExplicit === true &&
      (now.envMode !== from.envMode || now.startFromOrigin !== from.startFromOrigin)) ||
    // A folder that exists reports its own branch. A new worktree starts from the one that the
    // draft names, which the picker fills in when it is empty. A pick of the user is announced.
    (isNewWorktree && from.branch !== null && now.branch !== from.branch) ||
    now.worktreeRepositories?.join("\n") !== from.worktreeRepositories?.join("\n")
  );
}

/**
 * Whether auto balance moved the draft since `from`. It stays within the project and names the
 * machine. That is no choice of the user, so a message that can still change its machine follows.
 */
export function isRebalanced(from: DraftSessionState, now: DraftSessionState): boolean {
  return (
    draftMoved(from, now) &&
    now.logicalProjectKey === from.logicalProjectKey &&
    now.loadBalancedEnvironmentId === now.environmentId
  );
}

const departures = new Map<string, Set<() => void>>();

/**
 * A choice calls this exactly when it changes or confirms the destination of THIS draft, also the
 * one that it has already, before it waits for something. An open menu or dialog is no choice, and
 * neither is work on another draft. What waits for the old destination ends. `key`: draft or thread.
 */
export function announceDeparture(key: string | null | undefined): void {
  for (const leave of departures.get(key ?? "") ?? []) leave();
}

/** Calls `onLeave` when the user chooses a destination. Returns how to stop. */
export function watchDeparture(key: string, onLeave: () => void): () => void {
  const waiting = departures.get(key) ?? new Set();
  departures.set(key, waiting.add(onLeave));
  return () => {
    waiting.delete(onLeave);
    if (waiting.size === 0 && departures.get(key) === waiting) departures.delete(key);
  };
}

/**
 * Calls `onLeave` once when the draft leaves `from`, or starts to unless `until` is "left".
 * Returns how to stop.
 */
export function watchDestination(
  draftId: DraftId,
  from: DraftThreadState,
  onLeave: () => void,
  until: "leaving" | "left" = "leaving",
): () => void {
  const leave = () => {
    stop();
    onLeave();
  };
  const check = () => {
    if (isElsewhere(from, readDraft(draftId))) leave();
  };
  const unsubscribe = useComposerDraftStore.subscribe(check);
  const stopDeparture = until === "leaving" ? watchDeparture(draftId, leave) : () => {};
  const stop = () => {
    unsubscribe();
    stopDeparture();
  };
  check();
  return stop;
}

/**
 * Runs one wait of a message that goes to `from`. Ends with "left" as soon as the draft goes
 * elsewhere, also when `run` never does. `run` must record nothing after its signal aborts.
 */
export async function whileDestinationStays<T>(
  draftId: DraftId | null | undefined,
  from: DraftThreadState | null | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | "left"> {
  const controller = new AbortController();
  const { signal } = controller;
  if (!draftId || !from) return run(signal);
  const { promise: left, resolve } = Promise.withResolvers<"left">();
  const stop = watchDestination(draftId, from, () => {
    controller.abort();
    resolve("left");
  });
  try {
    return signal.aborted ? "left" : await Promise.race([left, run(signal)]);
  } finally {
    stop();
  }
}

/** The destination of a message that is sent now. */
export const takeDestination = (draftId: DraftId | null) => (draftId ? readDraft(draftId) : null);

const movedSends = new Set<DraftId>();

/** Whether a send of this draft waits to start again on the machine that auto balance chose. */
export const takeMovedSend = (draftId: DraftId | null) =>
  draftId !== null && movedSends.delete(draftId);

/**
 * Cancels a send that waits for its images when the user chooses another destination. Returns how to
 * stop. Stopped because the images are ready, it says whether auto balance moved the draft, also when it moved
 * back: that send must end too, since it has the settings from before, and then starts again.
 */
export function watchHeldSend(
  target: ComposerThreadTarget,
  targetKey: string,
  settle: (result: { readonly status: "cancelled" }) => void,
): (isReady: boolean) => boolean {
  const draftId = typeof target === "string" ? target : null;
  const sentFrom = takeDestination(draftId);
  const leave = () => {
    settle({ status: "cancelled" });
    // Not a static import: this module loads before the toasts can.
    void import("../components/chat/forkMessageStayed").then((notice) =>
      notice.reportMessageStayed(),
    );
  };
  let isMoved = false;
  const check = () => {
    const now = draftId && readDraft(draftId);
    if (!now || !sentFrom) return;
    if (isRebalanced(sentFrom, now)) isMoved = true;
    // After an automatic move the workspace follows its machine. A choice by hand is announced.
    else if (isMoved ? draftMoved(sentFrom, now) : isElsewhere(sentFrom, now)) leave();
  };
  const unsubscribe = useComposerDraftStore.subscribe(check);
  const stopDeparture = watchDeparture(targetKey, leave);
  return (isReady) => {
    unsubscribe();
    stopDeparture();
    if (!draftId || !isReady || !isMoved) return false;
    movedSends.add(draftId);
    return true;
  };
}
