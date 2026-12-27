/**
 * Fork: Up next, the ordered list of threads that want the user. Rules fill it, and a mark says
 * where a person or an agent placed one thread. Strings stay open, so that a value from a newer
 * version survives an older server.
 * @module forkUpNext
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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
  /** Epoch milliseconds of the server of the thread. A client sends 0, and the server stamps it. */
  placedAt: Schema.Finite,
  /** Grows with each mark, so the last one on top is first and the last one at the bottom is last. */
  order: Schema.Finite,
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
