import { describe, expect, it } from "@effect/vitest";
import { issueFilterFields, toggleIssueFilterValue } from "./issues.ts";

describe("issue filter fields", () => {
  const sprint = { id: "sprint", name: "Sprint", values: [{ id: "7", name: "Sprint 7" }] };

  it("keeps picks no tracker offers visible so they can be cleared", () => {
    expect(issueFilterFields([sprint], { sprint: ["9", "7"], cycle: ["3"] })).toEqual([
      { ...sprint, values: [{ id: "9", name: "9" }, ...sprint.values] },
      { id: "cycle", name: "cycle", values: [{ id: "3", name: "3" }] },
    ]);
  });

  it("drops a field once its last value is unchecked", () => {
    const filters = toggleIssueFilterValue({ sprint: ["7"] }, "component", "web");
    expect(filters).toEqual({ sprint: ["7"], component: ["web"] });
    expect(toggleIssueFilterValue(filters, "sprint", "7")).toEqual({ component: ["web"] });
  });
});
