/**
 * Fork: one Undo for an action on many threads. Each thread that changed has its entry in the list
 * of `showThreadUndoNotice`, and the claim of the entry names its batch. A first entry stands for
 * the action itself, from its start to its end: its Undo stops what was not sent.
 */
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";

import { randomUUID } from "../lib/utils";
import type { showThreadUndoNotice } from "./showThreadUndoNotice";

type UndoOptions = Parameters<typeof showThreadUndoNotice>[0];

export class ThreadUndoBatch {
  isUndone = false;
  private isOpen = true;
  private done = 0;
  private readonly start: UndoOptions;

  constructor(
    action: UndoOptions["action"],
    private readonly total: number,
    /** Runs the Undo of one thread, or leaves the thread alone. */
    private readonly takeBack: (
      threadKey: string,
      undo: UndoOptions["undo"],
    ) => ReturnType<UndoOptions["undo"]>,
    show: typeof showThreadUndoNotice,
  ) {
    this.start = {
      action,
      claim: ThreadUndo.ownedBy(this, () => ThreadUndo.begin("batch", randomUUID())),
      failureTitle: "",
      undo: async () => {
        this.isUndone = true;
        // No error, and not counted as undone.
        return AsyncResult.failure(Cause.interrupt());
      },
    };
    show(this.start);
  }

  /** Every claim that `act` begins belongs to this batch, however late its answer comes. */
  send<A>(act: () => Promise<A>): Promise<A> {
    return ThreadUndo.ownedBy(this, act);
  }

  close() {
    this.isOpen = false;
    this.start.claim.finish();
  }

  progress() {
    return this.isOpen ? msg`${{ done: this.done }} of ${{ total: this.total }},` : null;
  }

  /** Puts a thread that changed next to the others of its batch. */
  add(list: UndoOptions[], entry: UndoOptions) {
    if (this.isStart(entry)) return void list.push(entry);
    // Undo takes its entries out before anything else, so this one is taken back at once.
    if (!list.includes(this.start)) this.isUndone = true;
    this.done += 1;
    const { threadKey } = entry.claim;
    const undo = () => this.takeBack(threadKey, entry.undo);
    const last = list.findLastIndex((other) => batchOf(other) === this);
    list.splice(last === -1 ? list.length : last + 1, 0, { ...entry, undo });
  }

  isStart(entry: UndoOptions) {
    return entry === this.start;
  }
}

export const batchOf = ({ claim }: Pick<UndoOptions, "claim">) =>
  claim.owner instanceof ThreadUndoBatch ? claim.owner : undefined;

export function addUndo(list: UndoOptions[], entry: UndoOptions) {
  const batch = batchOf(entry);
  if (batch) batch.add(list, entry);
  else list.push(entry);
}

/** A thread of a running action does not take the shortcut back from a text field. */
export const claimsShortcut = (entry: UndoOptions) => batchOf(entry)?.isStart(entry) ?? true;

/** The entries of the notice that shows now, the newest first. */
export let shown: ReadonlyArray<UndoOptions> = [];

/** Returns whether the notice needs its whole time again: it is another one, or got one more. */
export function show(next: ReadonlyArray<UndoOptions>): boolean {
  const before = shown;
  shown = next;
  return next.some((entry) => !before.includes(entry)) || next.at(-1) !== before.at(-1);
}
