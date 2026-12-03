import { describe, expect, it } from "vite-plus/test";

import { type CacheEntry, staleEntries } from "./fork-actions-cache-prune.ts";

const entry = (id: number, key: string, createdAt: string, version = "linux"): CacheEntry => ({
  id,
  key,
  version,
  createdAt,
});

describe("staleEntries", () => {
  it("keeps the newest entry per key prefix and cache version", () => {
    const stale = staleEntries([
      entry(1, "pnpm-full-v1-Linux-X64-aaa", "2026-12-03T06:49:00Z"),
      entry(2, "pnpm-full-v1-Linux-X64-bbb", "2026-12-03T09:20:00Z"),
      entry(3, "gradle-transforms-v1-ccc", "2026-12-03T07:22:00Z"),
      entry(4, "gradle-transforms-v1-ddd", "2026-12-03T04:52:00Z"),
      // The same key on another OS has another version, so each OS keeps its entry.
      entry(5, "pnpm-verified-v1-aaa", "2026-12-03T06:52:00Z", "macos"),
      entry(6, "pnpm-verified-v1-aaa", "2026-12-03T06:49:00Z", "linux"),
      entry(7, "pnpm-verified-v1-bbb", "2026-12-03T09:19:00Z", "linux"),
      entry(8, "nodash", "2026-12-01T00:00:00Z"),
      entry(9, "nodash", "2026-12-02T00:00:00Z"),
    ]);
    expect(stale.map((item) => item.id).toSorted()).toEqual([1, 4, 6]);
  });
});
