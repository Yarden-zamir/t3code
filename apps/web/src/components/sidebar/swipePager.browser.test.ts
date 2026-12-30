import { expect, it, onTestFinished } from "vite-plus/test";

import { createSwipePager } from "./swipePager";

/** Four pages. `swipe` sends the events of a trackpad, 12 ms apart, with their own clock. */
function mountPager() {
  const pager = createSwipePager();
  const box = document.createElement("div");
  box.style.width = "240px";
  box.innerHTML = `<div style="display:flex">${"<section></section>".repeat(4)}</div>`;
  document.body.append(box);
  const stop = pager.listen(box);
  const opened: number[] = [];
  const page = {
    index: 0,
    count: 4,
    hasTabs: true,
    order: "a,b,c,d",
    onSelect: (at: number) => opened.push(at),
  };
  pager.attachPages(box.firstElementChild as HTMLElement, page);
  onTestFinished(() => {
    pager.attachPages(null, page);
    stop();
    box.remove();
  });
  let now = 1_000;
  const swipe = (direction: 1 | -1, strength: number, pushes: number) => {
    // Fingers rest between two swipes.
    now += 500;
    let size = 4;
    for (let index = 0; size >= 1; index += 1) {
      size = index < pushes ? Math.min(strength, size + strength / 4) : size * 0.93;
      now += 12;
      const event = new WheelEvent("wheel", { deltaX: direction * size, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: now });
      box.dispatchEvent(event);
    }
  };
  return { pager, opened, swipe };
}

it("moves one page for a flick of any strength, and further only while the fingers push", () => {
  const { pager, opened, swipe } = mountPager();
  for (const strength of [18, 40, 90]) {
    swipe(1, strength, 8);
    expect(pager.index()).toBe(1);
    swipe(-1, strength, 8);
    expect(pager.index()).toBe(0);
  }
  swipe(1, 60, 60);
  expect(pager.index()).toBeGreaterThan(1);
  // The tab opens after the slide, or at once when a key or a click comes first.
  expect(opened).toEqual([]);
  pager.flush();
  expect(opened).toEqual([pager.index()]);
});

it("stays at the last page", () => {
  const { pager, swipe } = mountPager();
  for (let index = 0; index < 6; index += 1) swipe(1, 40, 8);
  expect(pager.index()).toBe(3);
});
