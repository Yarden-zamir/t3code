import {
  UP_NEXT_MARKS_MAX,
  type UpNextMark,
  type UpNextMarks,
} from "@t3tools/contracts/forkUpNext";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";

import { applyMessagePinsPatch } from "./messagePins.ts";

/** Fork: a patch of the `upNextMarks` server setting, by thread id. `null` removes that mark. */
export type UpNextMarksPatch = Readonly<Record<string, UpNextMark | null>>;

/**
 * Fork: the server merge of a marks patch. A mark with `placedAt` 0 is a new placement: the server
 * stamps it, because it compares with open times of the same server. Past the cap a new mark is
 * dropped and a saved one never is. The client removes used-up marks first and reports a full list.
 */
export function applyUpNextMarksPatch(
  current: UpNextMarks,
  patch: UpNextMarksPatch,
  now: number,
): UpNextMarks {
  const next = new Map(Object.entries(current).filter(([threadId]) => patch[threadId] !== null));
  let order = Math.max(0, ...Object.values(current).map((mark) => mark.order));
  for (const [threadId, mark] of Object.entries(patch)) {
    if (mark === null || (!next.has(threadId) && next.size >= UP_NEXT_MARKS_MAX)) continue;
    next.set(threadId, mark.placedAt === 0 ? { ...mark, placedAt: now, order: ++order } : mark);
  }
  return Object.fromEntries(next);
}

/** Fork: settings that a merge would break: their patch names single entries, or replaces them whole. */
export function forkEntryPatches(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): Partial<Pick<ServerSettings, "pinnedMessages" | "upNextMarks" | "upNextRules">> {
  // oxlint-disable-next-line effecttsgo/global-date -- the patch merge is plain code
  const now = Date.now();
  return {
    ...(patch.upNextRules === undefined ? {} : { upNextRules: patch.upNextRules }),
    ...(patch.pinnedMessages === undefined
      ? {}
      : { pinnedMessages: applyMessagePinsPatch(current.pinnedMessages, patch.pinnedMessages) }),
    ...(patch.upNextMarks === undefined
      ? {}
      : { upNextMarks: applyUpNextMarksPatch(current.upNextMarks, patch.upNextMarks, now) }),
  };
}
