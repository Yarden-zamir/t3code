import appCss from "~/index.css?inline";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import type { SaveForAllInput } from "@t3tools/contracts/forkSaveForAll";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { getClientSettings } from "~/hooks/useSettings";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  publishFakeServerConfig,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act } from "../../test/render";
import { toastManager } from "../components/ui/toast";

const JOINED: MachineMapClientState = {
  joined: true,
  machine: { id: "place-self", name: "studio" },
  settings: { server: {}, client: {} },
  connection: {
    status: "registered",
    detail: null,
    reachedMachines: 1,
    linkProxy: false,
    cardError: null,
  },
};
const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

const KEYS: Record<string, string> = {
  "Glass opacity": "glassOpacity",
  Contrast: "appearanceContrast",
};

const toasts = (...titles: ReadonlyArray<string>) =>
  vi.waitFor(() => {
    const shown = [...document.querySelectorAll('[data-slot="toast-title"]')];
    expect(shown.map(({ textContent }) => textContent).toSorted()).toEqual(titles.toSorted());
  });

async function styledPage() {
  const stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1100, 800);
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = appCss;
  stack.defer(() => css.remove());
  return stack;
}

/** The server learns `machineMap.saveForAll`, as after an update. */
async function updateServer() {
  const response = await fetch("/.well-known/t3/environment");
  const environment = decodeDescriptor(await response.json());
  const capabilities = { ...environment.capabilities, saveForAll: true };
  await act(() => publishFakeServerConfig({ environment: { ...environment, capabilities } }));
}

it("a save for all environments is one command, and a notice stays until a share works", async () => {
  await using _page = await styledPage();
  using _environment = installFakeEnvironment([], { settings: { branchNamingMode: "static" } });
  using _state = answerRpc(WS_METHODS.machineMapSubscribe, () =>
    Stream.concat(Stream.make(JOINED), Stream.never),
  );
  const usual: Array<ServerSettingsPatch> = [];
  using _usual = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { readonly patch: ServerSettingsPatch }) => {
      usual.push(patch);
      return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...patch });
    },
  );
  const forAll: Array<SaveForAllInput> = [];
  using _forAll = answerRpc(WS_METHODS.machineMapSaveForAll, (input: SaveForAllInput) => {
    forAll.push(input);
    const settings = { ...DEFAULT_SERVER_SETTINGS, ...input.patch };
    const status = forAll.length === 1 ? "failed" : "published";
    return Effect.succeed({ status, settings, keys: ["branchNamePrefix"] });
  });
  await using _app = await openApp("/settings/worktrees");
  const prefix = page.getByRole("textbox", { name: "Branch prefix" });

  // An older server only saves, and the person learns that nothing was shared.
  await userEvent.fill(prefix, "older");
  await userEvent.tab();
  await expect.element(page.getByText("Not shared: Branch name prefix")).toBeVisible();
  expect(usual).toEqual([{ branchNamePrefix: "older" }]);
  expect(forAll).toEqual([]);

  await updateServer();
  await userEvent.fill(prefix, "all");
  await userEvent.tab();
  await vi.waitFor(() => expect(forAll).toEqual([{ patch: { branchNamePrefix: "all" } }]));
  // The new notice takes the place of the old one.
  await toasts("Not shared: Branch name prefix");
  expect(usual).toHaveLength(1);
  await userEvent.fill(prefix, "again");
  await userEvent.tab();
  await toasts();
});

it("each setting has its own notice, and other toasts stay", async () => {
  await using _page = await styledPage();
  using _environment = installFakeEnvironment([], { settings: { branchNamingMode: "static" } });
  using _state = answerRpc(WS_METHODS.machineMapSubscribe, () =>
    Stream.concat(Stream.make(JOINED), Stream.never),
  );
  const forAll: Array<SaveForAllInput> = [];
  using _forAll = answerRpc(WS_METHODS.machineMapSaveForAll, (input: SaveForAllInput) => {
    forAll.push(input);
    const settings = { ...DEFAULT_SERVER_SETTINGS, ...input.patch };
    return Effect.succeed(
      forAll.length === 1
        ? { status: "failed", settings, keys: ["branchNamePrefix", "deleteOldToolCalls"] }
        : { status: "published", settings, keys: ["branchNamePrefix"] },
    );
  });
  await using _app = await openApp("/settings/worktrees");
  await updateServer();
  const title = "Another toast";
  const other = toastManager.add({ title, timeout: 0 });
  const prefix = page.getByRole("textbox", { name: "Branch prefix" });
  await userEvent.fill(prefix, "first");
  await userEvent.tab();
  await toasts(title, "Not shared: Branch name prefix", "Not shared: Delete old tool calls");
  await userEvent.fill(prefix, "second");
  await userEvent.tab();
  await toasts(title, "Not shared: Delete old tool calls");
  toastManager.close(other);
});

it("a slider for all environments shares its last value once, and no value of one machine", async () => {
  await using _page = await styledPage();
  using _environment = installFakeEnvironment([]);
  using _state = answerRpc(WS_METHODS.machineMapSubscribe, () =>
    Stream.concat(Stream.make(JOINED), Stream.never),
  );
  const forAll: Array<SaveForAllInput> = [];
  using _forAll = answerRpc(WS_METHODS.machineMapSaveForAll, (input: SaveForAllInput) => {
    forAll.push(input);
    // The first request is lost on its way.
    if (forAll.length === 1) {
      return Effect.fail(new ServerSettingsError({ settingsPath: "", operation: "write-file" }));
    }
    return Effect.succeed({ status: "published", keys: ["appearanceContrast"] });
  });
  await using app = await openApp("/settings/appearance");
  await updateServer();
  await expect.element(page.getByRole("slider", { name: "Glass opacity" })).toBeVisible();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  // Without a wait between two steps, so a slow machine cannot end the pause in between.
  const slide = (name: string, value: number) => {
    const slider = page.getByRole("slider", { name }).element();
    setValue.call(slider, String(value));
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    // This app shows each step at once.
    expect(getClientSettings()).toMatchObject({ [KEYS[name]!]: value });
  };
  const steps = Array.from({ length: 20 }, (_, step) => (step % 2 === 0 ? 60 : 65));
  for (const value of steps) slide("Glass opacity", value);
  slide("Contrast", 120);
  expect(forAll).toEqual([]);

  await app.router.navigate({
    to: "/settings/appearance",
    search: { machine: ENVIRONMENT_ID },
  });
  slide("Contrast", 130);
  await vi.waitFor(() => expect(forAll).toHaveLength(2), { timeout: 5_000 });
  expect(forAll).toEqual([
    { client: { glassOpacity: 65 } },
    { client: { appearanceContrast: 120 } },
  ]);

  await toasts("Not shared: Glass opacity");
});
