/**
 * Fork: rules that match threads, in sidebar tabs and other fork lists. Stored rules decode with open
 * strings and clients skip unknown ones: a closed schema makes an older server reject the settings
 * patch or reset a `settings.json` from a newer version.
 * @module threadRules
 */
import * as Schema from "effect/Schema";

import { keepUnknownKeys } from "./forkKeepUnknownKeys.ts";

/** What a rule compares. `tab` compares the sidebar tab that holds the thread. */
export const ThreadRuleField = Schema.Literals([
  "tab",
  "project",
  "owner",
  "status",
  "unread",
  "woke",
  "provider",
  "createdBy",
  "background",
  "title",
]);
export type ThreadRuleField = typeof ThreadRuleField.Type;

/**
 * A rule this version knows. "is" matches a thread that has one of `values`, and "is_not" matches
 * a thread that has none of them. A `title` value matches when the title contains it. Null stands
 * for "none", for example a project without a repository.
 */
export const ThreadRule = Schema.Struct({
  field: ThreadRuleField,
  operator: Schema.Literals(["is", "is_not"]),
  values: Schema.Array(Schema.NullOr(Schema.String)),
});
export type ThreadRule = typeof ThreadRule.Type;

/** A rule as stored. It can come from a newer version; see `isKnownThreadRule`. */
export const StoredThreadRule = keepUnknownKeys(
  Schema.Struct({
    field: Schema.String,
    operator: Schema.String,
    values: Schema.Array(Schema.NullOr(Schema.String)),
  }),
);
export type StoredThreadRule = typeof StoredThreadRule.Type;

export const isKnownThreadRule = Schema.is(ThreadRule);
