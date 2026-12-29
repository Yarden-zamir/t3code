import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "Making a notification next keeps the next shortcut from sending an untouched draft",
  WEB,
  async ({ t3, browser, screen }) => {
    const project = await t3.project("demo");
    const target = await t3.thread({
      project,
      title: "Search results",
      messages: ["Check filters"],
    });
    const draft = await t3.thread({ project, title: "Spring plans", messages: ["Review plans"] });
    await t3.open(draft, {
      upNextEnabled: true,
      inAppNotificationsEnabled: true,
      inAppNotificationSeconds: 90,
    });

    const next = browser.locator("[data-up-next-line]");
    const composer = screen.getByTestId("composer-editor");
    await composer.fill("Save for later");
    await screen.getByRole("button", "Next: Search results").tap();
    await screen.getByRole("button", "Next: Spring plans").tap();
    await expect(next).toContainText("Unsent draft");
    await expect(composer).toContainText("Save for later");

    const { cli } = makeState(T3_HOME);
    await runPromise(cli(["thread", "send", target.threadId, "Check again", "--wait", "--json"]));
    const queue = screen.getByRole("button", "Make this next", { exact: true });
    await queue.tap();
    await expect(queue).toBeHidden();
    await expect(next).toContainText("Search results");
    await expect(next).toContainText("Unsent draft");
    await browser.keyboard.press("ControlOrMeta+Enter");
    await screen.getByRole("button", "Next: Spring plans").tap();
    await expect(composer).toContainText("Save for later");
  },
);
