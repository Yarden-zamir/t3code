import { describe, expect, it } from "vite-plus/test";

import { openThreadsFirst } from "./openThreadsFirst.ts";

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
