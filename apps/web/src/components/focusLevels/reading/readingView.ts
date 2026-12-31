import { type ReadingArea, scrollToShow } from "./readingCursor";

/** Fork: where the reader sees the chat, and how it scrolls for the keyboard cursor. */

/** Two lines of text stay in view past the cursor. */
export const CONTEXT_PX = 52;
const SETTLE_FRAMES = 3;
const GLIDE_MS = 140;

/** The part of the timeline that nothing covers: below its fade, above the composer. */
export function visibleArea(scroller: HTMLElement, within?: Element | null): ReadingArea {
  const { ownerDocument } = scroller;
  const box = scroller.getBoundingClientRect();
  const root = getComputedStyle(ownerDocument.documentElement);
  const fade =
    Number.parseFloat(root.getPropertyValue("--workspace-titlebar-scroll-fade-height")) *
    Number.parseFloat(root.fontSize);
  let top = box.top + (fade || 0);
  // The header of a code block stays at the top while its code scrolls under it.
  const header = within
    ?.closest(".chat-markdown-codeblock")
    ?.querySelector(".chat-markdown-codeblock-header");
  if (header) top += header.getBoundingClientRect().height;
  let { bottom } = box;
  for (const cover of ownerDocument.querySelectorAll("[data-chat-composer-stack]")) {
    const rect = cover.getBoundingClientRect();
    const overlaps = rect.left < box.right && rect.right > box.left && rect.height > 0;
    if (overlaps && rect.top > box.top && rect.top < bottom) bottom = rect.top;
  }
  return { top, bottom: Math.max(bottom, top + 1) };
}

/** Scrolls the boxes between the text and the timeline, such as long output or wide code. */
export function scrollInside(range: Range, edge: "start" | "end", scroller: HTMLElement) {
  const { commonAncestorContainer: common } = range;
  let box = common.nodeType === 1 ? (common as Element) : common.parentElement;
  for (; box && box !== scroller; box = box.parentElement) {
    const tall = box.scrollHeight > box.clientHeight + 1;
    const wide = box.scrollWidth > box.clientWidth + 1;
    if (!tall && !wide) continue;
    const { overflowX, overflowY } = getComputedStyle(box);
    const view = box.getBoundingClientRect();
    const rects = range.getClientRects();
    const at = edge === "start" ? rects[0] : rects[rects.length - 1];
    if (!at) return;
    if (tall && (overflowY === "auto" || overflowY === "scroll")) {
      box.scrollTop += scrollToShow(view, at, edge, 24, false);
    }
    if (wide && (overflowX === "auto" || overflowX === "scroll")) {
      const side = edge === "start" ? at.left : at.right;
      const text = { top: side, bottom: side };
      box.scrollLeft += scrollToShow({ top: view.left, bottom: view.right }, text, edge, 24, false);
    }
  }
}

/**
 * `follow` scrolls at once by what `measure` says is missing. The list puts estimated rows in
 * place a frame later, so the next frames measure again. `glide` turns a page of a long piece in
 * a short motion, so that the eye keeps its line.
 */
export function makeScroller(view: Window) {
  let frame: number | null = null;
  let finish: (() => void) | null = null;
  const stop = () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
    finish = null;
  };
  return {
    stop,
    /** Ends a motion where it was going, before the next key measures. */
    settle: () => {
      const end = finish;
      stop();
      end?.();
    },
    follow: (scroller: HTMLElement, measure: () => number) => {
      stop();
      const move = () => {
        const missing = measure();
        if (Math.abs(missing) >= 1) scroller.scrollTop += missing;
      };
      move();
      let left = SETTLE_FRAMES;
      const again = () => {
        frame = null;
        move();
        left -= 1;
        if (left > 0) frame = view.requestAnimationFrame(again);
      };
      frame = view.requestAnimationFrame(again);
    },
    glide: (scroller: HTMLElement, distance: number, atOnce: boolean) => {
      stop();
      if (atOnce || view.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        scroller.scrollTop += distance;
        return;
      }
      const start = view.performance.now();
      let done = 0;
      const to = (part: number) => {
        // Relative steps: the list may move the text as it measures new rows.
        scroller.scrollTop += (part - done) * distance;
        done = part;
      };
      finish = () => to(1);
      const step = (now: number) => {
        const part = Math.min(1, Math.max(0, (now - start) / GLIDE_MS));
        to(1 - (1 - part) ** 3);
        if (part < 1) frame = view.requestAnimationFrame(step);
        else stop();
      };
      frame = view.requestAnimationFrame(step);
    },
  };
}
