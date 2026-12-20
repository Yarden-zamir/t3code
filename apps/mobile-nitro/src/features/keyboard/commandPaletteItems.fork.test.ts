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
});
