/**
 * Fork: one change of the sidebar tabs, which the server applies to the tabs that it has then. A
 * client that sends the whole setting undoes what another device changed meanwhile.
 * @module forkSidebarTabEdit
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SaveForAllResult } from "./forkSaveForAll.ts";

const tabId = TrimmedNonEmptyString;
/** `environmentId:threadId`, as in the assignments of the setting. */
const threadKeys = Schema.Array(TrimmedNonEmptyString);

/** The id `default` names the first tab. */
export const SidebarTabEdit = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("make"),
    /** From the client, so that it can open the tab at once. */
    tabId,
    name: TrimmedNonEmptyString,
    threadKeys,
  }),
  /** Without a name, the first tab has its usual one. Every other tab needs a name. */
  Schema.Struct({
    type: Schema.Literal("rename"),
    tabId,
    name: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("look"),
    tabId,
    icon: Schema.optionalKey(Schema.String),
    showName: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("move"), tabId, by: Schema.Literals([-1, 1]) }),
  Schema.Struct({ type: Schema.Literal("delete"), tabId }),
  Schema.Struct({
    type: Schema.Literal("assign"),
    tabId,
    threadKeys,
    /** The rules alone put these threads there, so they need no entry. */
    byRules: Schema.Boolean,
  }),
]);
export type SidebarTabEdit = typeof SidebarTabEdit.Type;

export const SidebarTabEditResult = Schema.Struct({
  /** `gone`: the tab no longer exists or holds no threads, and nothing changed. */
  outcome: Schema.Literals(["saved", "gone"]),
  /** Whether the other machines got it too. */
  shared: SaveForAllResult.fields.status,
});
export type SidebarTabEditResult = typeof SidebarTabEditResult.Type;
