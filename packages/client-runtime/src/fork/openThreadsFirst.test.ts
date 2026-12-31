import { describe, expect, it } from "vite-plus/test";

import { nextPaletteOrder, openThreadsFirst, rankPaletteMessages } from "./openThreadsFirst.ts";

const thread = (name: string, match: object = {}) => ({
  name,
  match: { score: 1, quality: 1, strong: true, ...match },
});
const names = (ranked: ReturnType<typeof thread>[]) =>
  openThreadsFirst(ranked).map(({ name }) => name);

describe("openThreadsFirst", () => {
  it("puts settled threads below open ones, and keeps the order inside both", () => {
    expect(
      names([
        thread("settled 1", { settled: true }),
        thread("open 1"),
        thread("settled 2", { settled: true }),
        thread("open 2"),
      ]),
    ).toEqual(["open 1", "open 2", "settled 1", "settled 2"]);
  });

  it("keeps a settled thread first that the query names or that was picked for it", () => {
    for (const named of [{ quality: 1.5 }, { linked: true }, { pickedExactly: true }]) {
      expect(names([thread("settled", { settled: true, ...named }), thread("open")])).toEqual([
        "settled",
        "open",
      ]);
    }
  });

  it("puts an open thread that matches only by its project below a settled title", () => {
    expect(
      names([thread("open", { contextOnly: true }), thread("settled", { settled: true })]),
    ).toEqual(["settled", "open"]);
  });
});

describe("matches in messages with @", () => {
  const picks = [{ query: "garden", at: 0 }];
  const subjects = {
    settled: { title: "Fence", activityAt: 0, settled: true },
    picked: {
      title: "Paint",
      activityAt: 0,
      settled: true,
      opens: { score: 1, openedAt: 0, picks },
    },
    open: { title: "Seeds", activityAt: 0 },
  };
  const matches = (["settled", "picked", "open"] as const).map((id) => ({
    id,
    quality: 1,
    hits: 1,
  }));
  const ranked = (filter: "threads" | null, query = "garden", now = 0) =>
    rankPaletteMessages(filter)(matches, ({ id }) => subjects[id], query, now).map(({ id }) => id);

  it("come before settled threads, except one that was picked for this query", () => {
    expect(ranked("threads").at(-1)).toBe("settled");
    expect(ranked("threads").at(0)).toBe("picked");
    expect(ranked("threads", "gard").at(0)).toBe("open");
    const later = 22 * 24 * 60 * 60 * 1000;
    expect(ranked("threads", "garden", later).at(0)).toBe("open");
  });

  it("start a new order when @ is added to a finished search", () => {
    const before = nextPaletteOrder(null)(null, "garden", ["settled", "open"], 1);
    const next = (filter: "threads" | null) =>
      nextPaletteOrder(filter)(before, "garden", ["open", "settled"], 1, { locked: true }).keys;
    expect(next(null)).toEqual(["settled", "open"]);
    expect(next("threads")).toEqual(["open", "settled"]);
  });
});
