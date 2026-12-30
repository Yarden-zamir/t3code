import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

// Longer than the wait for the next thread, so only a jump that does not wait for the answer passes.
const LATE_ANSWER_MS = 6_000;

test(
  "The next key goes on as a message or an answer leaves",
  WEB,
  async ({ t3, browser, screen }) => {
    const project = await t3.project("demo");
    const start = async (title: string, model?: string) => ({
      title,
      ...(await t3.thread({ project, title, messages: ["Go"], ...(model && { model }) })),
    });
    const home = await start("Home");
    const first = await start("First stop");
    const second = await start("Second stop");
    const asks = await start("Asks something", "question");
    const others = [first, second, asks];

    // The answers of the server arrive late, in their order, while `lateBy` is set.
    await browser.addInitScript(() => {
      const state = window as unknown as { lateBy: number };
      state.lateBy = 0;
      const Native = window.WebSocket;
      window.WebSocket = class extends Native {
        last = 0;
        override addEventListener(type: string, listener: never, options?: never) {
          if (type !== "message") return super.addEventListener(type, listener, options);
          const deliver = listener as unknown as (event: Event) => void;
          const late = (event: Event) => {
            this.last = Math.max(performance.now() + state.lateBy, this.last);
            window.setTimeout(() => deliver(event), this.last - performance.now());
          };
          super.addEventListener(type, late, options);
        }
      };
    });
    const answerLate = (ms: number) =>
      browser.evaluate((value) => {
        (window as unknown as { lateBy: number }).lateBy = value;
        return value;
      }, ms);
    const composer = screen.getByTestId("composer-editor");
    const line = browser.locator("[data-up-next-line]");
    const path = () => browser.evaluate(() => decodeURIComponent(location.pathname));

    /** Presses the key, and expects the thread that the line named before. */
    const goOn = async () => {
      const shown = (await line.textContent()) ?? "";
      const next = others.find(({ title }) => shown.includes(title));
      expect(next).toBeDefined();
      await answerLate(LATE_ANSWER_MS);
      await browser.keyboard.press("ControlOrMeta+Enter");
      await expect.poll(path, { timeout: 4_000 }).toContain(next!.threadId);
      await answerLate(0);
    };

    await t3.open(home, { upNextEnabled: true });
    await expect(line).toContainText("Enter");
    await composer.fill("One more");
    await goOn();
    await t3.open(home, { upNextEnabled: true });
    await expect(screen.getByText("One more", { exact: true })).toHaveCount(1);

    // A question without a text field: the focus is on its header.
    await t3.open(asks, { upNextEnabled: true });
    await expect(screen.getByText("Strict schemas (Recommended)")).toBeVisible();
    await browser.keyboard.press("1");
    await goOn();
    await t3.open(asks, { upNextEnabled: true });
    // The agent got the answer: the thread waits as a finished one, not with its question.
    const row = browser.locator(`[data-queue-item$="${asks.threadId}"]`);
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("Input");
  },
);
