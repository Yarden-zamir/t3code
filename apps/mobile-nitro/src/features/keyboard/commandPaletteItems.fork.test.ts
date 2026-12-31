import { describe, expect, it } from "vite-plus/test";

import { filterCommandPaletteItems, type CommandPaletteItem } from "./commandPaletteItems";

const NOW = Date.UTC(2026, 11, 20);

function item(key: string, title: string, kind: CommandPaletteItem["kind"]): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms: [],
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("action", "Garden settings", "action"),
  item("project", "Garden app", "project"),
  item("env:thread", "Plan the garden beds", "thread"),
  item("env:message", "Compost tracker", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("command palette @ filter (fork)", () => {
  it("lists only threads for a bare @", () => {
    expect(keys(filterCommandPaletteItems(items, "@", [], NOW))).toEqual([
      "env:thread",
      "env:message",
    ]);
  });

  it("keeps only thread and message matches", () => {
    expect(keys(filterCommandPaletteItems(items, "@garden", ["env:message"], NOW))).toEqual([
      "env:thread",
      "env:message",
    ]);
    expect(keys(filterCommandPaletteItems(items, "garden", [], NOW))).toEqual(
      expect.arrayContaining(["action", "project", "env:thread"]),
    );
  });

  it("lists open threads before settled ones, also in messages", () => {
    const settled = (key: string, title: string): CommandPaletteItem => ({
      ...item(key, title, "thread"),
      threadSearch: { title, activityAt: NOW, settled: true },
    });
    const list = [
      settled("old", "Garden plan"),
      settled("old-message", "Compost"),
      item("open", "Plan the garden", "thread"),
      item("open-message", "Watering", "thread"),
    ];
    expect(
      keys(filterCommandPaletteItems(list, "@garden", ["old-message", "open-message"], NOW)),
    ).toEqual(["open", "old", "open-message", "old-message"]);
    expect(keys(filterCommandPaletteItems(list, "@", [], NOW))).toEqual([
      "open",
      "open-message",
      "old",
      "old-message",
    ]);
  });
});
