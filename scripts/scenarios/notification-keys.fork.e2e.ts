import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "The keys on the newest notification make its thread next and open the other one",
  WEB,
  async ({ t3, browser, screen, app }) => {
    const project = await t3.project("demo");
    const start = (title: string) => t3.thread({ project, title, messages: ["Go"] });
    const home = await start("Spring plans");
    const older = await start("Search results");
    const newer = await start("Dark mode");
    await t3.open(home, {
      upNextEnabled: true,
      inAppNotificationsEnabled: true,
      inAppNotificationSeconds: 90,
    });
    const composer = screen.getByTestId("composer-editor");
    await composer.fill("Keep");
    await browser.keyboard.type(" this text");

    const { cli } = makeState(T3_HOME);
    const finish = (thread: { readonly threadId: string }) =>
      runPromise(cli(["thread", "send", thread.threadId, "Again", "--wait", "--json"]));
    const toasts = browser.locator('[data-slot="toast-viewport"] [data-slot="toast-title"]');
    const keyed = (command: string) =>
      browser.locator(`[data-slot="toast-viewport"] [data-keybinding-command="${command}"]`);
    const chips = (command: string) =>
      browser.locator(
        `[data-slot="toast-viewport"] [data-keybinding-command="${command}"] [data-slot="kbd"]`,
      );
    const open = keyed("notification.open");
    const makeNext = keyed("notification.makeNext");
    const path = () => browser.evaluate(() => decodeURIComponent(location.pathname));
    await finish(older);
    await expect(toasts).toHaveCount(1);
    await finish(newer);
    await expect(toasts).toHaveCount(2);

    // Only the newest one shows the keys, without a hover.
    await expect(open).toHaveCount(1);
    await expect(makeNext).toHaveCount(1);
    await expect(chips("notification.open")).toBeVisible();
    await expect(chips("notification.makeNext")).toBeVisible();
    await expect(open).toHaveAttribute("aria-keyshortcuts", /^Alt.*ArrowUp$/);
    const still = () =>
      expect
        .poll(() =>
          browser.evaluate(
            () =>
              document
                .querySelector('[data-slot="toast-viewport"]')!
                .getAnimations({ subtree: true }).length,
          ),
        )
        .toBe(0);
    for (const colorScheme of ["light", "dark"] as const) {
      await browser.emulateMedia({ colorScheme });
      await browser.setViewport({ width: 1280, height: 800 });
      await still();
      await app.screenshot(`notification-keys-${colorScheme}`);
      await browser.setViewport({ width: 390, height: 800 });
      await still();
      await app.screenshot(`notification-keys-narrow-${colorScheme}`);
    }
    await browser.setViewport({ width: 1280, height: 800 });

    await composer.focus();
    await browser.keyboard.press("ControlOrMeta+Alt+ArrowDown");
    await expect(browser.locator("[data-up-next-line]")).toContainText("Dark mode");
    await expect(toasts).toHaveCount(1);
    await expect(chips("notification.open")).toBeVisible();
    await still();
    await app.screenshot("notification-keys-after-make-next");
    expect(await path()).toContain(home.threadId);
    await expect(composer).toContainText("Keep this text");

    await browser.keyboard.press("ControlOrMeta+Alt+ArrowUp");
    await expect.poll(path).toContain(older.threadId);
    await expect(toasts).toHaveCount(0);

    // Without a notification the key reaches the page.
    await browser.evaluate(() => {
      window.addEventListener("keydown", (event) => {
        if (event.key === "ArrowUp") document.title = `reached ${event.defaultPrevented}`;
      });
      return null;
    });
    await browser.keyboard.press("ControlOrMeta+Alt+ArrowUp");
    await expect.poll(() => browser.evaluate(() => document.title)).toBe("reached false");

    await t3.open(home);
    await expect(composer).toContainText("Keep this text");
  },
);
