/**
 * Fork: Up next, the ordered list of threads that want the user. Rules fill it, and a mark says
 * where a person or an agent placed one thread. Strings stay open, so that a value from a newer
 * version survives an older server.
 * @module forkUpNext
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { StoredThreadRule } from "./threadRules.ts";

export const UP_NEXT_MARKS_MAX = 200;
const UP_NEXT_NOTE_MAX = 80;

/** `first`: the open sidebar tab, then the others. `one` also asks before it leaves the tab. */
export const UpNextTabs = Schema.Literals(["first", "all", "one"]);
export type UpNextTabs = typeof UpNextTabs.Type;

/** What the keys for the thread below and above do while Up next is on. */
export const UpNextThreadKeys = Schema.Literals(["sidebar", "upNext"]);
export type UpNextThreadKeys = typeof UpNextThreadKeys.Type;

/** One row of the list. A thread goes to the first row that is on and whose rules all match it. */
export const UpNextRow = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  on: Schema.Boolean,
  rules: Schema.Array(StoredThreadRule),
});
export type UpNextRow = typeof UpNextRow.Type;

export const UpNextRules = Schema.Struct({
  /** Null until the user changes a row, so a later version can improve the default rows. */
  rows: Schema.NullOr(Schema.Array(UpNextRow)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** Threads that match all of these rules are in no row. Marks list them anyway. */
  leaveOut: Schema.Array(StoredThreadRule).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type UpNextRules = typeof UpNextRules.Type;

/** What a person or an agent did to one thread. It lives on the server of the thread. */
export const UpNextMark = Schema.Struct({
  /** `top`, `bottom`, `removed`, or `none` for a note on a thread that keeps its row. */
  place: Schema.String,
  /** Epoch milliseconds of the server of the thread. It also orders the marks of all machines. */
  placedAt: Schema.Finite,
  /** The event of the thread at that time, see `upNextEvent`. A different one is news. */
  event: Schema.String,
  /** The thread of the agent that placed it. Absent for a person. */
  agent: Schema.optional(ThreadId),
  note: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(UP_NEXT_NOTE_MAX))),
});
export type UpNextMark = typeof UpNextMark.Type;

/** The marks of an environment by thread id. */
export const UpNextMarks = Schema.Record(Schema.String, UpNextMark).check(
  Schema.isMaxProperties(UP_NEXT_MARKS_MAX),
);
export type UpNextMarks = typeof UpNextMarks.Type;

export const UpNextPlaceInput = Schema.Struct({
  threadId: ThreadId,
  ...Struct.pick(UpNextMark.fields, ["place", "event"]),
});
export type UpNextPlaceInput = typeof UpNextPlaceInput.Type;

export class UpNextPlaceError extends Schema.TaggedError<UpNextPlaceError>()("UpNextPlaceError", {
  /** `full`: every one of `UP_NEXT_MARKS_MAX` marks still counts. */
  reason: Schema.Literals(["full", "failed"]),
}) {
  override get message(): string {
    return this.reason === "full"
      ? `Up next already holds ${UP_NEXT_MARKS_MAX} threads that were placed by hand.`
      : "Up next could not save the change.";
  }
}

/**
 * Whether a place at the top or the bottom is over: the thread was opened, snoozed or settled after
 * it, on any device. Times are epoch milliseconds of the server of the thread.
 */
export const isUpNextPlaceOver = (
  mark: Pick<UpNextMark, "place" | "placedAt">,
  thread: { readonly openedAt: number; readonly parkedAt: number },
) =>
  thread.parkedAt > mark.placedAt || (mark.place !== "removed" && thread.openedAt > mark.placedAt);
