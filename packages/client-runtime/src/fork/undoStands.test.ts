import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadShellUpdate } from "../state/threadCommandQueue.ts";
import * as Updates from "../state/threadShellUpdates.ts";
import { isAsActionLeft } from "./undoStands.ts";

const NOW = "2026-12-31T12:00:00.000Z";
const MINE = "2026-12-31T13:00:00.000Z";
const THEIRS = "2027-01-05T09:00:00.000Z";
const now = DateTime.makeUnsafe(NOW);
type Row = Parameters<ThreadShellUpdate>[0];

/** The rows go through the updates that the list shows, so the rules cannot drift from them. */
const row = (more: object = {}) =>
  ({
    id: "a",
    status: "idle",
    pendingRuntimeRequest: null,
    archivedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    ...more,
  }) as unknown as Row;
const shellOf = (source: Row) => {
  const iso = (time: DateTime.Utc | null | undefined) =>
    time == null ? null : DateTime.formatIso(time);
  return {
    archivedAt: iso(source.archivedAt),
    pinnedAt: iso(source.pinnedAt),
    settledOverride: source.settledOverride,
    snoozedUntil: iso(source.snoozedUntil),
  };
};
const apply = (source: Row, ...updates: ReadonlyArray<ThreadShellUpdate>) =>
  updates.reduce((current, update) => update(current, now, true), source);

const starts = {
  idle: row(),
  pinned: apply(row(), Updates.pin({})),
  settled: apply(row(), Updates.settle),
  snoozed: apply(row(), Updates.snooze({ snoozedUntil: "2026-12-31T18:00:00.000Z" })),
  "pinned and snoozed": apply(
    row(),
    Updates.pin({}),
    Updates.snooze({ snoozedUntil: "2026-12-31T18:00:00.000Z" }),
  ),
  "snoozed until a time that has passed": row({
    snoozedUntil: DateTime.makeUnsafe("2026-12-31T11:00:00.000Z"),
  }),
};
const actions = {
  Settled: { action: { kind: "Settled" }, update: Updates.settle },
  Snoozed: {
    action: { kind: "Snoozed", until: MINE },
    update: Updates.snooze({ snoozedUntil: MINE }),
  },
  Unpinned: { action: { kind: "Unpinned" }, update: Updates.unpin },
} as const;
/** What another device can do since. Each one changes at least one of the results above. */
const others = {
  settle: Updates.settle,
  unsettle: Updates.unsettle({ reason: "user" }),
  snooze: Updates.snooze({ snoozedUntil: THEIRS }),
  unsnooze: Updates.unsnooze,
  pin: Updates.pin({}),
  unpin: Updates.unpin,
  archive: Updates.archive,
};
const kinds = Object.keys(actions) as ReadonlyArray<keyof typeof actions>;
const startNames = Object.keys(starts) as ReadonlyArray<keyof typeof starts>;

describe("isAsActionLeft", () => {
  it.each(kinds.flatMap((kind) => startNames.map((start) => [kind, start] as const)))(
    "%s: Undo works on a thread that was %s",
    (kind, start) => {
      const { action, update } = actions[kind];
      const before = starts[start];
      const live = apply(before, update);
      expect(isAsActionLeft(action, shellOf(before), shellOf(live), now.epochMilliseconds)).toBe(
        true,
      );
    },
  );

  // True where the other device did what was so already, and Undo replaces nothing.
  it.each([
    ["Settled", "idle", { settle: true, unsnooze: true, unpin: true }],
    ["Snoozed", "idle", { unsettle: true, unpin: true }],
    ["Snoozed", "settled", { unpin: true }],
    ["Snoozed", "pinned", { unsettle: true }],
    ["Unpinned", "pinned", { unsettle: true, unsnooze: true, unpin: true }],
    ["Unpinned", "pinned and snoozed", { unsettle: true, unpin: true }],
  ] as const)("%s on a thread that was %s: a newer change stops Undo", (kind, start, same) => {
    const { action, update } = actions[kind];
    const before = starts[start];
    const mine = apply(before, update);
    const stands = Object.entries(others).filter(([, other]) =>
      isAsActionLeft(action, shellOf(before), shellOf(apply(mine, other)), now.epochMilliseconds),
    );
    expect(stands.map(([name]) => name).sort()).toEqual(Object.keys(same).sort());
  });
});
