/**
 * Fork: Up next, the ordered list of threads that want the user. Rules fill it.
 * @module forkUpNext
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { StoredThreadRule } from "./threadRules.ts";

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
  /** Threads that match all of these rules are in no row. */
  leaveOut: Schema.Array(StoredThreadRule).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Pinned threads come before all others of their tab, whatever their row. */
  pinnedFirst: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type UpNextRules = typeof UpNextRules.Type;
