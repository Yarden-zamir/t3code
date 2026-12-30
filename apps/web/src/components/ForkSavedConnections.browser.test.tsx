import { RegistryContext } from "@effect/atom-react";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { savedConnectionsAtom } from "../connection/forkSavedConnections";
import { ForkSidebarItems, LateMachineNotice } from "./ForkSavedConnections";
import { SidebarMenu, SidebarProvider } from "./ui/sidebar";

/** A desktop shell that counts the tries. */
function installBridge() {
  let retries = 0;
  window.desktopBridge = {
    recoverSavedConnections: async (way: string) => void (retries += way === "restart" ? 1 : 0),
  } as unknown as DesktopBridge;
  return {
    retries: () => retries,
    [Symbol.dispose]: () => {
      delete window.desktopBridge;
    },
  };
}

describe("ForkSidebarItems", () => {
  it("explains a thread of a machine that is only late", async () => {
    const registry = AtomRegistry.make();
    registry.set(savedConnectionsAtom, "loading");
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <LateMachineNotice fallback="Thread unavailable" />
      </RegistryContext.Provider>,
    );
    await expect.element(page.getByText("Thread unavailable")).toBeVisible();
    registry.set(savedConnectionsAtom, "loaded");
    await expect.element(page.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect.element(page.getByText("Thread unavailable")).not.toBeInTheDocument();
  });

  it("says that the connections wait, and offers another try only after Deny", async () => {
    const registry = AtomRegistry.make();
    registry.set(savedConnectionsAtom, "waiting");
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <SidebarMenu className="flex-row">
            <ForkSidebarItems />
          </SidebarMenu>
        </SidebarProvider>
      </RegistryContext.Provider>,
    );
    await page.getByRole("button", { name: "Waiting for the Mac keychain" }).click();
    await expect.element(page.getByText(/Always Allow/)).toBeVisible();
    const retry = page.getByRole("button", { name: "Restart and try again" });
    await expect.element(retry).not.toBeInTheDocument();

    registry.set(savedConnectionsAtom, "unavailable");
    await expect.element(page.getByText(/They are still saved/)).toBeVisible();
    using bridge = installBridge();
    await retry.click();
    expect(bridge.retries()).toBe(1);

    registry.set(savedConnectionsAtom, "ready");
    await expect.element(page.getByText(/They are still saved/)).not.toBeInTheDocument();
  });
});
