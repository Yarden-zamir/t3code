import { createMemoryHistory } from "@tanstack/react-router";
import {
  WS_METHODS,
  type ClientSettings,
  type MachineMapClientState,
  type ThreadCardLayout,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "~/hooks/useSettings";
import { readBrowserClientSettings, writeBrowserClientSettings } from "~/clientPersistenceStorage";
import * as primaryAuth from "~/environments/primary/auth";
import { getRouter } from "~/router";
import { useSearchQueryHistoryStore } from "~/searchQueryHistoryStore";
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

const first = threadWithHistory("search-first", 1);
const second = threadWithHistory("search-second", 1);
const storageKey = "t3code:thread-search-history:v1";

// Mounts the whole app on the second thread with `history` as the saved recent searches.
// Each test mounts its own app: one long flow overran the per-test timeout on slow CI runners.
async function openSidebarApp({
  history = [],
  desktop = null,
  settings = DEFAULT_CLIENT_SETTINGS,
}: {
  history?: ReadonlyArray<string>;
  desktop?: ThreadCardLayout | null;
  settings?: ClientSettings;
} = {}) {
  await using stack = new AsyncDisposableStack();
  const searchHistory = useSearchQueryHistoryStore.getState();
  searchHistory.clear();
  for (const query of history) searchHistory.remember(query);
  stack.use(
    installFakeEnvironment([first, second], { settings: { threadCardLayouts: { desktop } } }),
  );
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
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${second.id}`] }),
  );
  await router.load();
  // AppRoot owns the application router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${second.id}`);
  });
  return {
    app: stack.move(),
    router,
    search: screen.getByRole("combobox", { name: "Search threads" }),
    results: screen.getByRole("listbox", { name: "Thread search results" }),
    recent: screen.getByRole("listbox", { name: "Recent searches" }),
    clearHistory: screen.getByRole("button", { name: "Clear search history" }),
    clearSearch: screen.getByRole("button", { name: "Clear thread search" }),
  };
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
    await using _app = (await openSidebarApp()).app;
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

  await using _reloaded = (
    await openSidebarApp({
      desktop,
      settings: { ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: saved },
    })
  ).app;
  await expect.element(age).toBeVisible();
  publishFakeServerConfig({ settings: { threadCardLayouts: layouts } });
  await expect.element(branch).toBeVisible();
  await expect.element(title).toBeVisible();
  await expect.element(project).not.toBeInTheDocument();
  await expect.element(age).not.toBeInTheDocument();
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

it("keeps the search query and results after opening a result", async () => {
  const { app, router, search, results } = await openSidebarApp();
  await using _app = app;
  await userEvent.fill(search, "search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);

  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await expect.element(search).toHaveValue("search-");
  await expect.element(results.getByRole("option")).toHaveLength(2);
});

it("reopens and clears recent searches", async () => {
  const { app, search, results, recent, clearSearch, clearHistory } = await openSidebarApp({
    history: ["search-"],
  });
  await using _app = app;
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  const saved = recent.getByRole("option", { name: "search-", exact: true });
  await expect.element(saved).toBeVisible();
  await userEvent.fill(search, "no matching thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "no matching thread" })).toBeVisible();
  await saved.click();
  await expect.element(search).toHaveValue("search-");
  await expect.element(search).toHaveFocus();
  await expect.element(results.getByRole("option")).toHaveLength(2);
  await clearSearch.click();
  await expect.element(saved).toHaveLength(1);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(search).toHaveValue("search-");
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.element(recent).not.toBeInTheDocument();
  await search.click();
  await clearHistory.click();
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(recent).not.toBeInTheDocument();
});

it("shares recent searches across tabs and keeps them for the session when storage is full", async () => {
  const { app, router, search, results, recent, clearHistory } = await openSidebarApp();
  await using _app = app;
  localStorage.setItem(
    storageKey,
    JSON.stringify({ state: { queries: ["other tab"] }, version: 0 }),
  );
  await userEvent.fill(search, "current tab");
  await userEvent.keyboard("{Escape}");
  await expect.element(recent.getByRole("option", { name: "other tab" })).toBeVisible();
  localStorage.removeItem(storageKey);
  window.dispatchEvent(new StorageEvent("storage", { key: storageKey, storageArea: localStorage }));
  await expect.element(recent).not.toBeInTheDocument();

  const setItem = Storage.prototype.setItem;
  using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === storageKey) throw new DOMException("Storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await userEvent.fill(search, "search-");
  await results.getByRole("option", { name: new RegExp(first.title) }).click();
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${first.id}`);
  });
  await userEvent.fill(search, "session only");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(recent.getByRole("option", { name: "search-" })).toBeVisible();
  await expect.element(recent.getByRole("option", { name: "session only" })).toBeVisible();
  await clearHistory.click();
  await expect.element(recent).not.toBeInTheDocument();
});

it("widens the header icon buttons' touch targets without covering each other", async () => {
  const touch = async (enabled: boolean) => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
  };
  await touch(true);
  await using _touch = { [Symbol.asyncDispose]: () => touch(false) };
  const { app } = await openSidebarApp();
  await using _app = app;
  // Fork: the filter menu button takes the Projects menu's place at the left of the header.
  const projectsLocator = page.getByRole("button", { name: "Filter threads", exact: true });
  await expect.element(projectsLocator).toBeVisible();
  const projects = projectsLocator.element();
  const newThread = page.getByRole("button", { name: "New thread" }).element();
  const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest("button");
  const box = newThread.getBoundingClientRect();
  expect(hit(box.left + box.width / 2, box.bottom + 8)).toBe(newThread);
  const edge = projects.getBoundingClientRect();
  expect(hit(edge.right - 2, edge.top + edge.height / 2)).toBe(projects);
});
