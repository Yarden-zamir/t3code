/**
 * Fork: one Undo for an action on many threads. It has a notice of its own from the start, apart
 * from the ones of single actions. Undo stops what was not sent, takes back what is done, and takes
 * back the rest when its answer comes.
 */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { showThreadUndoNotice } from "./showThreadUndoNotice";

type UndoOptions = Parameters<typeof showThreadUndoNotice>[0];

const ACTIONS = { archive: "Archived", settle: "Settled", snooze: "Snoozed" } as const;

export interface ThreadUndoBatch {
  readonly total: number;
  /** False once every machine answered or ran out of time. */
  readonly isOpen: () => boolean;
  /** The threads that Undo takes back now. */
  readonly count: () => number;
  /** How many the last Undo took back. */
  readonly undone: () => number;
}

/** What the notice says while the action still runs, or null. */
export const undoProgress = ({ batch }: { readonly batch: ThreadUndoBatch | undefined }) =>
  batch?.isOpen() === true ? msg`${{ done: batch.count() }} of ${{ total: batch.total }},` : null;

/** The threads of each action that wait for an answer, by the key of their claim. */
const waiting = new Map<string, (done: UndoOptions) => void>();

/** Returns whether the action took back one thread. */
async function takeBack({ claim, undo, failureTitle }: UndoOptions): Promise<boolean> {
  const m = await getMessages();
  const failed = (error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(failureTitle),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
    return false;
  };
  try {
    const result = await undo();
    if (result._tag === "Success") return true;
    if (result._tag === "Refused") return failed(new Error(result.message));
    return isAtomCommandInterrupted(result) ? false : failed(squashAtomCommandFailure(result));
  } catch (error) {
    return failed(error);
  } finally {
    claim.finish();
  }
}

/** `show` is `showThreadUndoNotice`, which reads this file. */
export function startThreadUndoBatch(
  kind: keyof typeof ACTIONS,
  total: number,
  show: (notice: UndoOptions) => void,
) {
  let done: UndoOptions[] = [];
  let isOpen = true;
  let isUndone = false;
  let undone = 0;
  const count = () => done.filter(({ claim }) => claim.isCurrent()).length;
  const notice: UndoOptions = {
    action: ACTIONS[kind],
    batch: { total, isOpen: () => isOpen, count, undone: () => undone },
    // It lives as long as there is something to take back, so a late answer shows it again.
    claim: {
      key: "",
      isCurrent: () => !isUndone && (isOpen || count() > 0),
      finish: () => {},
    },
    failureTitle: "",
    undo: async () => {
      isUndone = true;
      const results = await Promise.all(
        done.filter(({ claim }) => claim.isCurrent()).map(takeBack),
      );
      undone = results.filter(Boolean).length;
      return AsyncResult.success(undefined);
    },
  };
  show(notice);
  return {
    isUndone: () => isUndone,
    /** Sends the action for one thread. What it did belongs to this Undo, however late. */
    send: async <A>(threadKey: string, act: () => Promise<A>): Promise<A> => {
      const key = ThreadUndo.keyOf(kind, threadKey);
      waiting.set(key, (one) => {
        if (isUndone) return void takeBack(one);
        done.push(one);
        show(notice);
      });
      try {
        return await act();
      } finally {
        waiting.delete(key);
      }
    },
    /** All that could be asked was asked. Undo stays for as long as after a single action. */
    close: () => {
      isOpen = false;
      if (count() > 0) show(notice);
      else ThreadUndo.changed();
    },
  };
}

/** Gives a finished action to the group that it belongs to. Returns false for a single action. */
export function joinThreadUndoBatch(done: UndoOptions): boolean {
  const join = waiting.get(done.claim.key);
  join?.(done);
  return join !== undefined;
}
