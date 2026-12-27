import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../test/render";
import { watchWindowUse, windowUsedRecently } from "./windowUse";

const MINUTE = 60_000;

describe("windowUsedRecently", () => {
  it("counts keyboard, pointer and focus for five minutes, not a resting pointer", () => {
    using _timers = fakeTimers();
    const wait = (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE);
    const stop = watchWindowUse();
    try {
      wait(4);
      expect(windowUsedRecently()).toBe(true);
      wait(1);
      expect(windowUsedRecently()).toBe(false);
      const move = () =>
        document.body.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, screenX: 7, screenY: 9 }),
        );
      for (const use of [
        () => document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true })),
        () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
        () => window.dispatchEvent(new Event("focus")),
        move,
      ]) {
        use();
        expect(windowUsedRecently()).toBe(true);
        wait(5);
        expect(windowUsedRecently()).toBe(false);
      }
      move();
      expect(windowUsedRecently()).toBe(false);
    } finally {
      stop();
    }
  });
});
