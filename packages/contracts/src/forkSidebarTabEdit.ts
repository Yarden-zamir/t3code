/**
 * Fork: one change of the sidebar tabs, which the server applies to the tabs that it has then. A
 * client that sends the whole setting undoes what another device changed meanwhile.
 * @module forkSidebarTabEdit
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SaveForAllResult } from "./forkSaveForAll.ts";
import { SidebarTabs } from "./sidebarTabs.ts";

export const SIDEBAR_TAB_NAME_MAX_LENGTH = 100;
const text = (max: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(max));
const tabId = text(200);
const name = text(SIDEBAR_TAB_NAME_MAX_LENGTH);
/** `environmentId:threadId`, as in the assignments of the setting. */
const threadKeys = Schema.Array(text(500)).check(Schema.isMaxLength(200));

/** The id `default` names the first tab. */
export const SidebarTabEdit = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("make"),
    /** From the client, so that it can open the tab at once. */
    tabId,
    name,
    threadKeys,
  }),
  /** Changes only what it names. */
  Schema.Struct({
    type: Schema.Literal("set"),
    tabId,
    /** Null gives the first tab its usual name back. Every other tab keeps the one it has. */
    name: Schema.optionalKey(Schema.NullOr(name)),
    icon: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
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
  /** The tabs after it. */
  tabs: SidebarTabs,
  /** Whether the other machines got it too. */
  shared: SaveForAllResult.fields.status,
});
export type SidebarTabEditResult = typeof SidebarTabEditResult.Type;
