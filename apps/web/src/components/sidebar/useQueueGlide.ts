import { type RefObject, useLayoutEffect, useRef } from "react";

/** A card that starts this far above the list can still show its end. In pixels. */
const TALLEST_CARD = 200;

/** Fork: cards of Up next that change their place glide there, and new ones fade in. */
export function useQueueGlide(list: RefObject<HTMLElement | null>) {
  const isStill = useRef(false);
  const before = useRef<ReadonlyMap<string, number> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures where the cards moved to in the DOM, to animate them from where they were
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const items = [...element.querySelectorAll<HTMLElement>("[data-queue-item]")];
    const now = new Map(items.map((item) => [item.dataset.queueItem!, item.offsetTop]));
    const old = before.current;
    before.current = now;
    const isPlaced = isStill.current;
    isStill.current = false;
    if (old === null || isPlaced || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    // With 500 cards the reads above take under a millisecond, but an animation of each card takes
    // about 100. So only a card that shows on its way moves.
    const top = element.scrollTop - TALLEST_CARD;
    const bottom = element.scrollTop + element.clientHeight;
    for (const item of items) {
      const key = item.dataset.queueItem!;
      const from = old.get(key);
      const to = now.get(key)!;
      if (Math.max(from ?? to, to) < top || Math.min(from ?? to, to) > bottom) continue;
      if (from === undefined) {
        item.animate([{ opacity: 0 }, {}], { duration: 200, easing: "ease-out" });
      } else if (from !== to) {
        // It can still be on its way from the change before.
        const moving = new DOMMatrix(getComputedStyle(item).transform).m42;
        const by = from - to + moving;
        item.animate([{ transform: `translate3d(0,${by}px,0)` }, { transform: "none" }], {
          duration: 320,
          easing: "cubic-bezier(0.25, 0.9, 0.3, 1)",
        });
      }
    }
  });
  /** After a drop the cards already stand where they end up. */
  return () => {
    isStill.current = true;
  };
}
