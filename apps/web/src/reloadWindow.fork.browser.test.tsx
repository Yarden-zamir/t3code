import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../test/render";
import { ConfirmDialogHost } from "./components/ConfirmDialogHost";
import { LateMachineNotice } from "./components/ForkSavedConnections";
import { savedConnectionsAtom } from "./connection/forkSavedConnections";
import { reloadWindow } from "./reloadWindow";
import { joinUnsavedContent } from "./unsavedContent";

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
});
