/**
 * Fork: one Undo for an action on many threads. Such an action runs for a while, because a machine
 * can answer late. Undo then takes back what is done, stops what was not sent, and takes back the
 * rest when its answer comes. It waits for no machine.
 */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";

interface Entry {
  readonly claim: ReturnType<typeof ThreadUndo.begin>;
  readonly undo: () => Promise<
    AtomCommandResult<unknown, unknown> | { readonly _tag: "Refused"; readonly message: string }
  >;
  readonly failureTitle: string;
}

interface Batch {
  isUndone: boolean;
  readonly onUndo: () => void;
  /** The threads that wait for an answer, by the key of their claim. */
  readonly sent: Set<string>;
}

const running = new Set<Batch>();
const batches = new WeakMap<Entry["claim"], Batch>();

/** Starts the Undo of an action. `kind` is the one that the action gives to `ThreadUndo.begin`. */
export function startThreadUndoBatch(kind: "archive" | "settle" | "snooze", onUndo: () => void) {
  const batch: Batch = { isUndone: false, onUndo, sent: new Set() };
  running.add(batch);
  return {
    isUndone: () => batch.isUndone,
    /** Sends the action for one thread. Its Undo notice belongs to this batch. */
    send: async <A>(threadKey: string, act: () => Promise<A>): Promise<A> => {
      const key = JSON.stringify([kind, threadKey]);
      batch.sent.add(key);
      try {
        return await act();
      } finally {
        batch.sent.delete(key);
      }
    },
    finish: () => void running.delete(batch),
  };
}

async function takeBack({ claim, undo, failureTitle }: Entry) {
  const m = await getMessages();
  const failed = (error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(failureTitle),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  try {
    const result = await undo();
    if (result._tag === "Refused") failed(new Error(result.message));
    else if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      failed(squashAtomCommandFailure(result));
  } catch (error) {
    failed(error);
  } finally {
    claim.finish();
  }
}

/**
 * Puts a new notice into `list`, the oldest first. One of a batch goes to the others of its batch,
 * so that a single action in between does not split them. One whose batch was undone is taken back
 * at once. Returns whether the list has it.
 */
export function addUndoNotice<E extends Entry>(list: E[], entry: E): boolean {
  const batch = [...running].find(({ sent }) => sent.has(entry.claim.key));
  if (batch === undefined) return list.push(entry) > 0;
  if (batch.isUndone) {
    void takeBack(entry);
    return false;
  }
  batches.set(entry.claim, batch);
  const last = list.findLastIndex(({ claim }) => batches.get(claim) === batch);
  list.splice(last === -1 ? list.length : last + 1, 0, entry);
  return true;
}

/** A notice stays while its action still runs. */
export const hasRunningBatch = (entries: ReadonlyArray<Entry>) =>
  entries.some(({ claim }) => {
    const batch = batches.get(claim);
    return batch !== undefined && running.has(batch);
  });

/** Undo of `entries` ends the actions that they belong to. */
export function endBatchesOf(entries: ReadonlyArray<Entry>) {
  for (const batch of new Set(entries.map(({ claim }) => batches.get(claim)))) {
    if (batch === undefined || batch.isUndone) continue;
    batch.isUndone = true;
    batch.onUndo();
  }
}
