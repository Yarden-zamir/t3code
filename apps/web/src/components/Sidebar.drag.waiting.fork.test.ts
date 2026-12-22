import { describe, expect, it } from "vite-plus/test";
import type { SortingStrategy } from "@dnd-kit/sortable";
import { createSidebarSortingStrategy } from "./Sidebar.drag";
import {
  sidebarListItemId,
  sidebarSectionHasCards,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});

const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });

const pinnedHeader = marker("pinned-header");

const divider = marker("pinned-divider");

const settledHeader = marker("settled-header");

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
        ? 36 * scale
        : item.kind === "thread"
          ? (sidebarSectionHasCards(item.section) ? cardHeight : 36) * scale
          : boundary
            ? 24 * scale
            : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

describe("sidebar drag projection", () => {
  it("sizes an unmeasured Waiting row as a card", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a1", "active"),
      marker("waiting-header"),
      thread("x", "waiting"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: false,
    });
    const args = layout(items, "p", "a1");
    // Scrolled out of view: the Waiting row has no measured rect.
    const rects = args.rects.map((rect, index) => (items[index] === items[5] ? undefined : rect));
    const settledIndex = items.indexOf(settledHeader);
    expect(strategy({ ...args, rects: rects as typeof args.rects, index: settledIndex })).toEqual(
      stationary,
    );
  });
});
