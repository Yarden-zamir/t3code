import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../test/render";
import { ConfirmDialogHost } from "./components/ConfirmDialogHost";
import { prepareClickedUpdateInstall } from "./components/desktop/DesktopUpdateNewerCheck";
import { LateMachineNotice } from "./components/ForkSavedConnections";
import { readAskingBridge } from "./components/settings/forkAskingBridge";
import { COMPOSER_DRAFT_STORAGE_KEY, useComposerDraftStore } from "./composerDraftStore";
import { savedConnectionsAtom } from "./connection/forkSavedConnections";
import { reloadWindow } from "./reloadWindow";
import { joinUnsavedContent } from "./unsavedContent";
import { unsavedContent } from "./windowContent";

const CONFLICT = "a file that is not saved, or a save conflict";

function holdContent() {
  const leaves = [
    joinUnsavedContent(CONFLICT, () => true),
    joinUnsavedContent("an image that is not ready", () => true),
  ];
  return { [Symbol.dispose]: () => leaves.forEach((leave) => leave()) };
}

describe("reloadWindow", () => {
  // Without the question, the click reloads this test page and the test fails.
  it("the Reload of the keychain notice names what is not saved, and Cancel keeps it", async () => {
    using _content = holdContent();
    const registry = AtomRegistry.make();
    registry.set(savedConnectionsAtom, "loaded");
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <LateMachineNotice fallback={null} />
        <ConfirmDialogHost />
      </RegistryContext.Provider>,
    );
    await page.getByRole("button", { name: "Reload" }).click();
    await expect
      .element(page.getByText("A file that is not saved, or a save conflict"))
      .toBeVisible();
    await expect.element(page.getByText("An image that is not ready")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByText("An image that is not ready")).not.toBeInTheDocument();
  });

  it("reloads without a question only when nothing is unsaved, else after a yes", async () => {
    let reloads = 0;
    const reload = () => void (reloads += 1);
    await using _screen = await render(<ConfirmDialogHost />);
    await reloadWindow(reload);
    expect(reloads).toBe(1);

    using _content = holdContent();
    const asked = reloadWindow(reload);
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(reloads).toBe(1);
    await page.getByRole("button", { name: "Confirm" }).click();
    await asked;
    expect(reloads).toBe(2);
  });

  it("the restart after Deny asks too", async () => {
    let restarts = 0;
    window.desktopBridge = {
      recoverSavedConnections: async () => void (restarts += 1),
    } as unknown as DesktopBridge;
    using _bridge = { [Symbol.dispose]: () => void delete window.desktopBridge };
    using _content = holdContent();
    const registry = AtomRegistry.make();
    registry.set(savedConnectionsAtom, "unavailable");
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <LateMachineNotice fallback={null} />
        <ConfirmDialogHost />
      </RegistryContext.Provider>,
    );
    await page.getByRole("button", { name: "Restart and try again" }).click();
    await expect.element(page.getByText("An image that is not ready")).toBeVisible();
    expect(restarts).toBe(0);
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => restarts).toBe(1);
  });

  it.each([
    ["Cancel", null],
    ["Confirm", "1.2.3"],
  ] as const)("a clicked update asks right before it installs: %s", async (button, version) => {
    using _content = holdContent();
    await using _screen = await render(<ConfirmDialogHost />);
    const bridge = {
      checkBeforeUpdateInstall: async () => ({ newerVersion: null }),
    } as unknown as DesktopBridge;
    const preparing = prepareClickedUpdateInstall(bridge, "1.2.3");
    await page.getByRole("button", { name: button }).click();
    expect(await preparing).toBe(version);
  });

  it("network settings that restart the app keep their state without a yes", async () => {
    const calls: string[] = [];
    window.desktopBridge = {
      setServerExposureMode: async (mode: string) => void calls.push(mode),
      getServerExposureState: async () => ({ mode: "local-only" }),
    } as unknown as DesktopBridge;
    using _bridge = { [Symbol.dispose]: () => void delete window.desktopBridge };
    using _content = holdContent();
    await using _screen = await render(<ConfirmDialogHost />);
    const changing = readAskingBridge()!.setServerExposureMode("network-accessible");
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await changing).toEqual({ mode: "local-only" });
    expect(calls).toEqual([]);
    expect(readAskingBridge()).toBe(readAskingBridge());
  });

  it("a message counts as unsaved while the storage is full", async () => {
    const thread = { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("draft") };
    const { setPrompt, clearComposerContent } = useComposerDraftStore.getState();
    using _draft = { [Symbol.dispose]: () => clearComposerContent(thread) };
    const label = "a message that could not be stored";
    {
      using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
      setPrompt(thread, "Keep me");
      expect(unsavedContent()).toContain(label);
      expect(unsavedContent()).toContain(label);
    }
    expect(unsavedContent()).not.toContain(label);
    {
      using _unreadable = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new DOMException("denied", "SecurityError");
      });
      setPrompt(thread, "Keep me too");
      expect(unsavedContent()).toContain(label);
    }
    expect(unsavedContent()).not.toContain(label);
    expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain("Keep me too");
  });
});
