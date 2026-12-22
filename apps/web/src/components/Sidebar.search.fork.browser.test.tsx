import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS, type MachineMapClientState } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { readBrowserClientSettings, writeBrowserClientSettings } from "~/clientPersistenceStorage";
import * as primaryAuth from "~/environments/primary/auth";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  publishFakeServerConfig,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("~/environments/primary/auth", { spy: true });
vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const thread = threadWithHistory("sidebar-fork", 1);

// Mounts the whole app on one thread. Each test mounts its own app.
async function openSidebarApp({ settings = DEFAULT_CLIENT_SETTINGS } = {}) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([thread]));
  __setClientSettingsForTests({
    ...settings,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  await page.viewport(1400, 900);
  const path = `/${ENVIRONMENT_ID}/${thread.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // AppRoot owns the application router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(path));
  return { app: stack.move() };
}

it("updates the open sidebar hint and the key that toggles the sidebar together", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using _app = (await openSidebarApp()).app;
  const toggle = page.getByRole("button", { name: "Toggle main sidebar" });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Control>}b{/Control}");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.hover(toggle);
  const oldKey = page.getByText("Ctrl+B", { exact: true });
  await expect.element(oldKey).toBeVisible();

  publishFakeServerConfig({
    keybindings: compileResolvedKeybindingsConfig([
      { command: "sidebar.toggle", key: "mod+alt+j" },
    ]),
  });
  await expect.element(page.getByText("Ctrl+Alt+J", { exact: true })).toBeVisible();
  await expect.element(oldKey).not.toBeInTheDocument();
  await expect.element(toggle).toHaveAttribute("aria-keyshortcuts", "Control+Alt+J");

  await userEvent.keyboard("{Control>}b{/Control}");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
});

it("persists the serving machine's settings and keeps later local edits after reload", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    __resetClientSettingsPersistenceForTests();
    localStorage.removeItem("t3code:client-settings:v1");
    localStorage.removeItem("t3code:machine-map:applied-client-settings");
  });
  const desired = { chatWidth: "wide", inAppNotificationsEnabled: false };
  using _map = answerRpc(WS_METHODS.machineMapSubscribe, () =>
    Stream.make({
      joined: true,
      machine: { id: "mac", name: null },
      connection: {
        status: "registered",
        detail: null,
        reachedMachines: 1,
        linkProxy: true,
        cardError: null,
      },
      settings: { server: {}, client: { ...desired } },
    } satisfies MachineMapClientState).pipe(Stream.concat(Stream.never)),
  );
  const settings = { ...DEFAULT_CLIENT_SETTINGS, inAppNotificationsEnabled: true };
  writeBrowserClientSettings(settings);
  {
    await using _app = (await openSidebarApp({ settings })).app;
    await vi.waitFor(() => expect(readBrowserClientSettings()).toMatchObject(desired));
    await persistClientSettingsPatch({ chatWidth: "comfortable" });
  }
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();
  expect(getClientSettings()).toMatchObject({
    chatWidth: "comfortable",
    inAppNotificationsEnabled: false,
  });
  desired.inAppNotificationsEnabled = true;
  await using _reloaded = (await openSidebarApp({ settings: getClientSettings() })).app;
  await vi.waitFor(() =>
    expect(readBrowserClientSettings()).toMatchObject({
      chatWidth: "comfortable",
      inAppNotificationsEnabled: true,
    }),
  );
});
