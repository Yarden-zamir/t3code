import { describe, expect, it } from "vite-plus/test";

import { issueViewMatches } from "./issueSavedViews";

const preferences = {
  who: "assigned",
  status: "open",
  filter: { sprint: ["7", "8"], component: ["10001"] },
  order: "created",
} as const;
const view = { id: "sprint", name: "Sprint work", preferences };

describe("saved issue views with tracker filters", () => {
  it("matches the same filter picks in any order, and no fewer", () => {
    expect(
      issueViewMatches(view, {
        ...preferences,
        filter: { component: ["10001"], sprint: ["8", "7"] },
      }),
    ).toBe(true);
    expect(issueViewMatches(view, { ...preferences, filter: { sprint: ["7"] } })).toBe(false);
  });
});
