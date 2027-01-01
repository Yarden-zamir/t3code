/// <reference lib="dom" />
// oxlint-disable effecttsgo/global-timers -- Pauses pace the recording.
import { expect } from "e2e";

import { readCursor, readingThread } from "./reading-chat.ts";
import { GARDEN_REPLIES } from "./reading-replies.ts";
import { test, WEB } from "./t3.ts";

const PAUSE_MS = 350;

test(
  "The keyboard alone reads, cites and uses a chat",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const thread = await readingThread({
      t3,
      baseUrl: app.baseUrl ?? "",
      title: "Garden plan",
      replies: GARDEN_REPLIES,
      prompts: ["Make a planner page", "Plan the garden", "Show the extras"],
    });
    // Links open in new tabs, which the recording would leave.
    await browser.addInitScript(() => {
      const state = window as unknown as { opened: string[] };
      state.opened = [];
      window.open = (url) => {
        state.opened.push(String(url));
        return null;
      };
    });
    await t3.open(thread, { keyboardFocusLevels: true });
    await screen.getByText("The picture shows all three beds.").waitFor();
    await browser.locator("[data-timeline-scroller]").waitFor();
    const text = async () => (await browser.evaluate(readCursor)).text;
    // The pauses let a viewer of the recording follow.
    const press = async (...keys: ReadonlyArray<string>) => {
      for (const key of keys) {
        await browser.keyboard.press(key);
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      }
    };
    const focus = () =>
      browser.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        return element?.dataset.timelineScroller !== undefined
          ? "chat"
          : element?.closest("[data-app-sidebar]")
            ? "sidebar"
            : (element?.getAttribute("aria-label") ?? element?.textContent ?? "");
      });

    // Escape: the last block, its message, the whole chat, the sidebar.
    await screen.getByTestId("composer-editor").tap();
    await press("Escape");
    await expect.poll(text).toBe("The picture shows all three beds.");
    await press("Escape");
    await expect.poll(text).toMatch(/^The notes are in README\.md\..*three beds\.$/);
    await press("Escape");
    await expect.poll(text).toBe("");
    expect(await focus()).toBe("chat");
    await press("Escape");
    expect(await focus()).toBe("sidebar");

    // Back in, and up over list levels into the reply before.
    await press("ControlOrMeta+Alt+Digit3", "Escape", "Alt+ArrowUp", "Alt+ArrowUp");
    await expect.poll(text).toMatch(/^The garden has three beds\./);
    await press("ArrowDown", "ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown");
    await expect.poll(text).toMatch(/^Herbs grow.*dries out faster\.$/);
    await app.screenshot("over-list-levels");
    await press("Shift+ArrowLeft", "Shift+ArrowLeft");
    await expect.poll(text).toMatch(/A clay pot dries$/);

    // Cite without a note, go on, and cite with one.
    await press("Alt+Enter", "ArrowDown");
    await expect.poll(text).toMatch(/^Tomatoes/);
    await press("Enter");
    await browser.keyboard.type("Plant these first");
    await press("Enter");
    await expect(screen.getByTestId("composer-editor")).toContainText("Tomatoes");
    await press("Escape");
    await expect.poll(text).toMatch(/^Tomatoes/);
    // And again, from elsewhere in the chat.
    await press("ArrowDown", "ArrowDown", "ControlOrMeta+Alt+Digit3", "Escape");
    await expect.poll(text).toMatch(/^Tomatoes/);

    // Tab to the links, the digit for one, and the button of the code block.
    await press("Tab", "Tab");
    expect(await focus()).toContain("frost table");
    await app.screenshot("numbers-on-links");
    await press("1", "Tab", "Tab", "Tab", "Tab", "Tab");
    expect(await focus()).toBe("Copy code");
    await press("Enter");
    await expect.poll(focus).toBe("Copied");
    await press("Escape");
    expect(await focus()).toBe("chat");

    // The page above the first reply: fill its field, press its button, and come back.
    await press("Alt+ArrowUp", "Alt+ArrowUp", "Alt+ArrowUp", "Enter", "Tab", "Tab");
    await browser.keyboard.type("Roses");
    await press("Tab", "Enter");
    await app.screenshot("inside-the-page");
    await expect(browser.frameLocator("iframe").getByText("Beds: Roses")).toBeVisible();
    await press("Escape");
    expect(await focus()).toBe("chat");
    await press("ArrowDown");
    await expect.poll(text).toBe("The planner is above. Type a name and press the button.");

    // A closed section opens and closes, and the file chip opens its file.
    await press("ControlOrMeta+ArrowDown", "ControlOrMeta+Alt+Digit3", "Escape");
    await expect.poll(text).toBe("The picture shows all three beds.");
    await press("ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp");
    await expect.poll(text).toBe("Tools for spring");
    await press("ArrowRight", "ArrowDown");
    await expect.poll(text).toBe("A spade and a rake.");
    await press("ArrowUp", "ArrowLeft", "ArrowUp", "Tab", "Enter");
    await expect(screen.getByText("Three beds and a shed.")).toBeVisible();
    await press("Escape");
    expect(await focus()).toBe("README.md");
    await press("ArrowDown");
    await expect.poll(text).toBe("Tools for spring");
  },
);
