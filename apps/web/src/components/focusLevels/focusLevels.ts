/**
 * Fork: focus levels are the screen areas (composer, timeline, right panel, sidebar) that keyboard
 * focus moves between. The DOM is the only state: the level is the area that holds
 * `document.activeElement`. Chat shortcut code low in the import graph imports this module, so it
 * imports nothing from the app but the helpers for pop-out windows.
 */

import { isElementOfAnyWindow } from "../../lib/ownerWindow";

export type FocusLevel = "composer" | "timeline" | "rightPanel" | "sidebar";

/** The client setting `keyboardFocusLevels`, set by `useFocusLevelShortcuts`. */
let levelsEnabled = false;

export function setFocusLevelsEnabled(enabled: boolean) {
  levelsEnabled = enabled;
}

export function focusLevelsEnabled(): boolean {
  return levelsEnabled;
}

/** Inner levels first: the composer sits inside the chat column, beside the timeline. */
const FOCUS_LEVEL_SELECTORS = [
  ["composer", '[data-chat-composer-surface="true"]'],
  ["timeline", '[data-assistant-citation-viewport="true"]'],
  ["rightPanel", ":has(> [data-right-panel-tabbar])"],
  ["sidebar", "[data-app-sidebar]"],
] as const satisfies ReadonlyArray<readonly [FocusLevel, string]>;

const TIMELINE_SCROLLER_SELECTOR = "[data-timeline-scroller]";
export const COMPOSER_EDITOR_SELECTOR = '[data-testid="composer-editor"]';
export const SIDEBAR_ROW_SELECTOR = [
  '[data-testid="sidebar-row-slim"]',
  '[data-testid="sidebar-row-card"]',
  '[data-testid="sidebar-draft-row"]',
].join(",");
/** Up next keeps the pages of the other tabs beside the open one, inert. */
export const SHOWN_SIDEBAR_ROW = `:is(${SIDEBAR_ROW_SELECTOR}):not([inert] *)`;

function levelSelector(level: FocusLevel): string {
  const entry = FOCUS_LEVEL_SELECTORS.find(([candidate]) => candidate === level);
  if (!entry) throw new Error(`Unknown focus level ${level}`);
  return entry[1];
}

export function focusLevelOf(target: EventTarget | null): FocusLevel | null {
  if (!isElementOfAnyWindow(target)) return null;
  for (const [level, selector] of FOCUS_LEVEL_SELECTORS) {
    if (target.closest(selector)) return level;
  }
  return null;
}

export function focusLevelElement(level: FocusLevel, doc: Document = document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(levelSelector(level));
}

/** Whether a timeline shows the chat of the composer that holds `target`. A side chat has its own. */
export function isTimelineOfComposer(timeline: HTMLElement, target: EventTarget | null): boolean {
  let area = isElementOfAnyWindow(target) ? target.parentElement : null;
  while (area && !area.querySelector(levelSelector("timeline"))) area = area.parentElement;
  return area?.querySelector(levelSelector("timeline")) === timeline;
}

/** Whether the composer that holds `target` has a quote in its draft. */
export const hasQuote = (target: EventTarget | null): boolean =>
  isElementOfAnyWindow(target) &&
  target.closest(levelSelector("composer"))?.querySelector("[data-composer-citation-chip]") != null;

/** The `when` flags of the focus levels while `keyboardFocusLevels` is off. */
export const FOCUS_LEVELS_OFF = {
  composerFocus: false,
  timelineFocus: false,
  rightPanelFocus: false,
  sidebarFocus: false,
} as const;

/**
 * The `when` flags of the focus levels. All are false while `keyboardFocusLevels` is off, so the
 * level keys fall back to the upstream rules for the same keys, such as `mod+f` for thread find.
 */
export function focusLevelContext(target: EventTarget | null) {
  const level = levelsEnabled ? focusLevelOf(target) : null;
  return {
    composerFocus: level === "composer",
    timelineFocus: level === "timeline",
    rightPanelFocus: level === "rightPanel",
    sidebarFocus: level === "sidebar",
  };
}

function focusTarget(level: FocusLevel, doc: Document): HTMLElement | null {
  const root = focusLevelElement(level, doc);
  // Fork: on a terminal thread, its shell takes the place of the composer.
  if (!root && level === "composer") {
    return doc.querySelector<HTMLElement>('[data-terminal-owner="terminal-thread"] textarea');
  }
  if (!root) return null;
  switch (level) {
    case "composer":
      return root.querySelector<HTMLElement>(COMPOSER_EDITOR_SELECTOR);
    case "timeline":
      return root.querySelector<HTMLElement>(TIMELINE_SCROLLER_SELECTOR);
    case "rightPanel":
      return (
        root.querySelector<HTMLElement>(
          '[data-active-tab="true"] [data-right-panel-tab-activate]',
        ) ?? root.querySelector<HTMLElement>("[data-right-panel-tab-activate]")
      );
    case "sidebar":
      return (
        root.querySelector<HTMLElement>(`${SHOWN_SIDEBAR_ROW}[aria-current="page"]`) ??
        root.querySelector<HTMLElement>(`${SHOWN_SIDEBAR_ROW}[aria-current="true"]`) ??
        root.querySelector<HTMLElement>(SHOWN_SIDEBAR_ROW)
      );
  }
}

/** Moves focus into a level. False when the level is not on screen. */
export function focusLevel(level: FocusLevel, doc: Document = document): boolean {
  const target = focusTarget(level, doc);
  if (!target) return false;
  target.focus({ preventScroll: level !== "sidebar" });
  if (level === "sidebar") target.scrollIntoView({ block: "nearest" });
  return doc.activeElement === target || target.contains(doc.activeElement);
}

const UP: Record<FocusLevel, FocusLevel | null> = {
  composer: "timeline",
  timeline: "sidebar",
  rightPanel: "sidebar",
  sidebar: null,
};

export function focusLevelUp(from: FocusLevel, doc: Document = document): boolean {
  const next = UP[from];
  return next !== null && focusLevel(next, doc);
}

/** Left to right on screen: sidebar, then the chat column, then the right panel. */
export function focusLevelSideways(
  from: FocusLevel,
  direction: "left" | "right",
  doc: Document = document,
): boolean {
  if (direction === "left") {
    if (from === "rightPanel") return focusLevel("timeline", doc);
    if (from === "composer" || from === "timeline") return focusLevel("sidebar", doc);
    return false;
  }
  if (from === "sidebar") return focusLevel("timeline", doc);
  if (from === "composer" || from === "timeline") return focusLevel("rightPanel", doc);
  return false;
}

/**
 * The highlight: one outline fade on the area that takes focus from the keyboard. A click shows
 * where focus went already, so it does not flash. It runs once per change, so it does not repaint
 * while the user works.
 */
export function watchFocusLevelChanges(highlightEnabled: () => boolean): () => void {
  let previous = focusLevelOf(document.activeElement);
  let lastInputWasKeyboard = false;
  const onKeyDown = () => {
    lastInputWasKeyboard = true;
  };
  const onPointerDown = () => {
    lastInputWasKeyboard = false;
  };
  const onFocusIn = (event: FocusEvent) => {
    const level = focusLevelOf(event.target);
    if (level === null || level === previous) {
      previous = level ?? previous;
      return;
    }
    previous = level;
    if (!lastInputWasKeyboard || !highlightEnabled()) return;
    const element = focusLevelElement(level);
    if (!element) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.animate(
      [
        { outline: "2px solid var(--ring)", outlineOffset: "-2px" },
        { outline: "2px solid transparent", outlineOffset: "-2px" },
      ],
      { duration: 450, easing: reduceMotion ? "step-end" : "ease-out" },
    );
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("focusin", onFocusIn);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("focusin", onFocusIn);
  };
}
