// oxlint-disable effecttsgo/global-timers -- An older app waits a frame between two moves.
import { expect } from "e2e";

import { readCursor, readingThread } from "./reading-chat.ts";
import { GARDEN_REPLIES } from "./reading-replies.ts";
import { test, WEB } from "./t3.ts";

test(
  "A selection that grows by key keeps its moving end above the composer",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const thread = await readingThread({
      t3,
      baseUrl: app.baseUrl ?? "",
      title: "Garden plan",
      replies: GARDEN_REPLIES,
      prompts: ["Plan the garden", "Show the whole year"],
    });
    await t3.open(thread, { keyboardFocusLevels: true });
    const start = screen.getByText("The full year is one long list of weeks.");
    await start.waitFor();
    await browser.locator("[data-timeline-scroller]").waitFor();
    const press = async (...keys: ReadonlyArray<string>) => {
      for (const key of keys) {
        await browser.keyboard.press(key);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };
    await screen.getByTestId("composer-editor").tap();
    await press("Escape");
    // To the first block of the last reply. An older app starts at the message and goes deeper.
    const older = (await browser.evaluate(readCursor)).text === "";
    await press(...(older ? ["ArrowUp", "ArrowRight"] : ["Alt+ArrowUp", "Alt+ArrowDown"]));
    await expect
      .poll(async () => (await browser.evaluate(readCursor)).text)
      .toBe("The full year is one long list of weeks.");
    // Over a code block that is taller than the view, to the text after it.
    await press("Shift+ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown");
    await app.screenshot("after-shift-down");
    await expect.poll(async () => (await browser.evaluate(readCursor)).text).toMatch(/as you like/);
    await expect
      .poll(async () => {
        const { end, composer } = await browser.evaluate(readCursor);
        return end > 0 && end < composer;
      })
      .toBe(true);
  },
);
