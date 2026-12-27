import type { UpNextMark } from "@t3tools/contracts/forkUpNext";
import { describe, expect, it } from "vite-plus/test";

import { applyUpNextMarksPatch } from "./forkUpNextMarks.ts";

const mark = (order: number, placedAt = 0): UpNextMark => ({
  place: "top",
  placedAt,
  order,
  event: "run:1",
});

describe("applyUpNextMarksPatch", () => {
  it("stamps new placements in patch order after the saved ones, and removes only its own", () => {
    const current = { a: mark(4, 10), b: mark(7, 20) };
    const marks = applyUpNextMarksPatch(current, { a: null, c: mark(0), d: mark(0) }, 1_000);
    expect(marks).toEqual({ b: mark(7, 20), c: mark(8, 1_000), d: mark(9, 1_000) });
    // An edit of a note keeps the place in the list.
    const noted = { ...mark(7, 20), note: "check the tax" };
    expect(applyUpNextMarksPatch(marks, { b: noted }, 1_000).b).toEqual(noted);
  });

  it("drops a new mark past the cap, unless the same patch makes room", () => {
    const full = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`t${n}`, mark(n, 10)]));
    expect(applyUpNextMarksPatch(full, { x: mark(0) }, 1_000)).toEqual(full);
    const fitted = applyUpNextMarksPatch(full, { x: mark(0), t5: null }, 1_000);
    expect([fitted.t5, fitted.x?.order]).toEqual([undefined, 200]);
  });
});
