import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
import type { ThreadCardLayout } from "@t3tools/contracts/slotLayout";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "~/hooks/useSettings";
import { readBrowserClientSettings, writeBrowserClientSettings } from "~/clientPersistenceStorage";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  publishFakeServerConfig,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

vi.mock("~/components/ThreadRouteView", () => ({ ThreadRouteView: () => null }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const first = threadWithHistory("search-first", 1);

const second = threadWithHistory("search-second", 1);

/** The whole app on the second thread. Each test mounts its own. */
async function openSidebarApp({
  settings = DEFAULT_CLIENT_SETTINGS,
  environment,
}: {
  settings?: ClientSettings;
  environment?: Parameters<typeof installFakeEnvironment>[1];
} = {}) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([first, second], environment));
  await page.viewport(1400, 900);
  stack.use(
    await openApp(`/${ENVIRONMENT_ID}/${second.id}`, () =>
      __setClientSettingsForTests({
        ...settings,
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      }),
    ),
  );
  return stack.move();
}

it("updates the open sidebar hint and the key that toggles the sidebar together", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  await using _app = await openSidebarApp();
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
    await using _app = await openSidebarApp({ settings });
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
  await using _reloaded = await openSidebarApp({ settings: getClientSettings() });
  await vi.waitFor(() =>
    expect(readBrowserClientSettings()).toMatchObject({
      chatWidth: "comfortable",
      inAppNotificationsEnabled: true,
    }),
  );
});

it("keeps local row edits under a synced custom card and restores them after reload", async () => {
  const desktop: ThreadCardLayout = {
    rows: [{ start: ["title"], end: ["age", "status"] }],
  };
  const layouts = DEFAULT_SERVER_SETTINGS.threadCardLayouts;
  const card = page.getByTestId("sidebar-row-card").filter({ hasText: second.title });
  const title = card.getByText(second.title, { exact: true });
  const project = card.getByText("render", { exact: true });
  const branch = card.getByText("main", { exact: true });
  const age = card.getByRole("img", { name: /^Started / });
  let saved = DEFAULT_CLIENT_SETTINGS.sidebarRowLayout;
  {
    await using _app = await openSidebarApp();
    await expect.element(project).toBeVisible();
    await expect.element(branch).not.toBeInTheDocument();
    publishFakeServerConfig({ settings: { threadCardLayouts: { ...layouts, desktop } } });
    await expect.element(age).toBeVisible();
    await expect.element(title).toBeVisible();
    await expect.element(project).not.toBeInTheDocument();

    await persistClientSettingsPatch(
      { sidebarRowLayout: { top: ["branch:wide"], hidden: ["projectName"] } },
      (settings) => {
        saved = settings.sidebarRowLayout;
        return Promise.resolve();
      },
    );
    await expect.element(age).toBeVisible();
    await expect.element(branch).not.toBeInTheDocument();
  }

  await using _reloaded = await openSidebarApp({
    environment: { settings: { threadCardLayouts: { desktop } } },
    settings: { ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: saved },
  });
  await expect.element(age).toBeVisible();
  publishFakeServerConfig({ settings: { threadCardLayouts: layouts } });
  await expect.element(branch).toBeVisible();
  await expect.element(title).toBeVisible();
  await expect.element(project).not.toBeInTheDocument();
  await expect.element(age).not.toBeInTheDocument();
});
