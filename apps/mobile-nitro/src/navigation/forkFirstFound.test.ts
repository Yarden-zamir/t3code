import { describe, expect, it } from "vite-plus/test";

import { firstFound } from "./forkFirstFound.ts";

const never = new Promise<string | null>(() => {});

describe("firstFound", () => {
  it("does not wait for a machine that never answers", async () => {
    expect(await firstFound([never, Promise.resolve("harbor")], 60_000)).toBe("harbor");
    expect(await firstFound([never, Promise.resolve(null)], 1)).toBe(null);
  });

  it("goes past empty and failed answers, and ends when all are in", async () => {
    const failed = Promise.reject<string | null>(new Error("closed"));
    expect(await firstFound([Promise.resolve(null), failed, Promise.resolve("a")], 60_000)).toBe(
      "a",
    );
    expect(await firstFound([Promise.resolve(null)], 60_000)).toBe(null);
    expect(await firstFound([], 60_000)).toBe(null);
  });
});
