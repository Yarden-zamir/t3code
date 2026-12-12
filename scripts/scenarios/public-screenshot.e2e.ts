/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test("A public thread capture excludes other work", WEB, async ({ t3, app, browser, screen }) => {
  const project = await t3.project("demo");
  const privateTitle = "Private canary";
  await t3.thread({ project, title: privateTitle, messages: ["Review the draft."] });
  const prompt = "Help me plan a garden.";
  const demo = await t3.thread({ project, title: "Garden planner", messages: [prompt] });
  await t3.open(demo);

  // The collapsed sidebar stays mounted offscreen. Check the entire viewport, including overlays.
  const inFrame = (text: string) =>
    browser.evaluate((needle) => {
      const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (!node.textContent?.includes(needle)) continue;
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight)
            return true;
        }
      }
      return false;
    }, text);
  await screen.getByText(privateTitle).waitFor();
  await expect(screen.getByText("first fixture turn complete")).toBeVisible();
  await expect(screen.getByText("Syncing messages...")).toBeHidden();
  await expect.poll(() => inFrame(privateTitle)).toBe(true);
  await screen.getByRole("button", "Toggle main sidebar").tap();
  await expect.poll(() => inFrame(prompt)).toBe(true);
  await expect.poll(() => inFrame(privateTitle)).toBe(false);
  await app.screenshot("public-thread");
});
