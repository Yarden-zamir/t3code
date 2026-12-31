import { describe, expect, it } from "vite-plus/test";

import { isAsActionLeft } from "./undoStands.ts";

const AT = "2026-12-31T12:00:00.000Z";
const LATER = "2026-12-31T18:00:00.000Z";
const idle = { archivedAt: null, pinnedAt: null, settledOverride: null, snoozedUntil: null };
const settled = { ...idle, settledOverride: "settled" as const };

describe("isAsActionLeft", () => {
  it.each([
    ["a settled thread", "Settled", settled, true],
    ["one that was opened again", "Settled", idle, false],
    ["one that was archived since", "Settled", { ...settled, archivedAt: AT }, false],
    [
      "the same wake time in another form",
      "Snoozed",
      { ...idle, snoozedUntil: "2026-12-31T12:00:00Z" },
      true,
    ],
    ["another wake time", "Snoozed", { ...idle, snoozedUntil: LATER }, false],
    ["a snooze that was ended", "Snoozed", idle, false],
    ["a snoozed thread that was settled since", "Snoozed", settled, false],
    ["an unpinned thread", "Unpinned", idle, true],
    ["one that was pinned again", "Unpinned", { ...idle, pinnedAt: AT }, false],
  ] as const)("%s after %s", (_name, action, thread, expected) => {
    expect(isAsActionLeft(action, thread, AT)).toBe(expected);
  });
});
