/**
 * Fork: where a message goes. It is taken when the user sends, watched during every wait, and
 * compared before the message leaves. A path that reads one part of it alone misses the others.
 */
import type { DraftId, DraftThreadState } from "../composerDraftStore";
import { useComposerDraftStore } from "../composerDraftStore";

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

const departures = new Map<string, Set<() => void>>();

/**
 * The user chose a destination: a machine, project, folder, checkout, mode or base. Every place
 * where they can do that calls this once, for the draft of the choice, before it waits for
 * something, and also when the choice is the one that the draft has already. What still waits for
 * the old destination ends: a message, or a checkout. `key` is a draft id or a thread key.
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
