import { describe, expect, it } from "vite-plus/test";

import {
  planSidebarThreadDrop,
  resolveNextUnreadThreadKey,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

describe("resolveNextUnreadThreadKey", () => {
  it.each([
    ["the next unread below the current", "b", ["c", "e"], "c"],
    ["wraps to the top", "d", ["a", "b"], "a"],
    ["skips the current thread even when unread", "c", ["c"], null],
    ["starts at the top without a current row", null, ["b", "d"], "b"],
    ["starts at the top when the current row is not listed", "z", ["d"], "d"],
    ["finds nothing without unread threads", "a", [], null],
  ] as const)("%s", (_, currentThreadKey, unread, expected) => {
    expect(
      resolveNextUnreadThreadKey({
        threadKeys: ["a", "b", "c", "d", "e"],
        currentThreadKey,
        isUnread: (key) => (unread as readonly string[]).includes(key),
      }),
    ).toBe(expected);
  });
});

describe("Working shelf (beta)", () => {
  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("waiting-header"),
      row("x1", "waiting"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working or Waiting shelf, and keeps them out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "a1", "x1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toMatchObject({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
      expect(resolveSidebarDropVerb("active", "waiting")).toBeNull();
    });

    it.each([
      ["working", "w1", "pinned", "p1"],
      ["working", "w1", "active", "a2"],
      ["working", "w1", "settled", "s1"],
      ["waiting", "x1", "active", "a2"],
    ] as const)(
      "does not move a %s thread into %s when its reference drag ends in the sidebar",
      (activeSection, activeKey, section, overKey) => {
        const target = resolveSidebarDropTarget(items, activeKey, overKey);
        expect(target?.section).toBe(section);
        expect(
          planSidebarThreadDrop({
            activeKey,
            activeSection,
            target: target!,
            pinnedOrder: ["p1"],
            pinnedKeysById: new Map([["p1", "m"]]),
            activeOrder: ["a1", "a2"],
            activeKeysById: new Map([
              ["a1", "f"],
              ["a2", "t"],
            ]),
            reorderableKeys: new Set(["p1", "a1", "a2", "w1", "x1", "s1"]),
          }),
        ).toEqual({ kind: "none" });
      },
    );

    it("arranges the rows it can write when another row's server cannot store an order", () => {
      const plan = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: {
          section: "active",
          pinnedOrder: [],
          activeOrder: ["offline", "a2", "a1"],
        },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a1", "a2"],
        activeKeysById: new Map([
          ["offline", null],
          ["a1", null],
          ["a2", null],
        ]),
        reorderableKeys: new Set(["a1", "a2"]),
      });
      expect(plan.kind).toBe("move-active");
      if (plan.kind !== "move-active") return;
      expect(plan.assignments.map(({ id }) => id)).toEqual(["a2", "a1"]);
      const [a2, a1] = plan.assignments.map(({ orderKey }) => orderKey);
      expect(a2! < a1!).toBe(true);

      const above = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: { section: "active", pinnedOrder: [], activeOrder: ["a2", "offline"] },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a2"],
        activeKeysById: new Map([
          ["offline", "m"],
          ["a2", "t"],
        ]),
        reorderableKeys: new Set(["a2"]),
      });
      expect(above.kind === "move-active" && above.assignments[0]!.orderKey < "m").toBe(true);
    });
  });
});
