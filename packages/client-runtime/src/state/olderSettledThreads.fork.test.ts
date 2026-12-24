import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  filteredOlderSettledPageCap,
  wantedOlderSettledPages,
  type OlderSettled,
  type OlderSettledPages,
} from "./olderSettledThreads.ts";

const DAY = 24 * 60 * 60 * 1000;

const environmentId = EnvironmentId.make("env-a");

const project = ProjectId.make("project-a");

const before = DateTime.formatIso(DateTime.makeUnsafe(50 * DAY));

const older: OlderSettled = {
  before,
  beforeMs: 50 * DAY,
  counts: new Map([[project, 3]]),
};

describe("wantedOlderSettledPages", () => {
  const full = (settledAt: string): OlderSettledPages => ({
    reads: [],
    frontier: { settledAt, threadId: ThreadId.make("t") },
    status: "ready",
  });

  it("caps automatic pagination per environment when filtered and advances on Show more", () => {
    const one = (pages: OlderSettledPages) => new Map([[environmentId, { older, pages }]]);
    expect(filteredOlderSettledPageCap(0)).toBe(0);
    expect(filteredOlderSettledPageCap(10)).toBe(1);
    expect(filteredOlderSettledPageCap(35)).toBe(2);

    const first = wantedOlderSettledPages({
      requested: new Map(),
      environments: one(full(before)),
      listedCount: 2,
      visibleCount: 10,
      maxPagesPerEnvironment: filteredOlderSettledPageCap(10),
    });
    expect(first).toEqual(new Map([[environmentId, 1]]));

    // Sparse tab still has fewer than 10 matches after page 1: stop until Show more raises visibleCount.
    const capped = wantedOlderSettledPages({
      requested: first,
      environments: one(full("2026-01-05T00:00:00.000Z")),
      listedCount: 2,
      visibleCount: 10,
      maxPagesPerEnvironment: filteredOlderSettledPageCap(10),
    });
    expect(capped).toBe(first);

    const afterShowMore = wantedOlderSettledPages({
      requested: first,
      environments: one(full("2026-01-05T00:00:00.000Z")),
      listedCount: 2,
      visibleCount: 35,
      maxPagesPerEnvironment: filteredOlderSettledPageCap(35),
    });
    expect(afterShowMore).toEqual(new Map([[environmentId, 2]]));
  });
});
