import appCss from "~/index.css?inline";
import type {
  MachineMapClientState,
  MachineMapShareSettingsInput,
} from "@t3tools/contracts/machineMapClient";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { answerRpc, installFakeEnvironment } from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

const JOINED: MachineMapClientState = {
  joined: true,
  machine: { id: "place-self", name: "studio" },
  settings: { server: {}, client: {} },
  connection: {
    status: "connecting",
    detail: null,
    reachedMachines: 0,
    linkProxy: false,
    cardError: null,
  },
};

it("a save for all environments shares its own value, and a failure offers to try again", async () => {
  await using stack = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1100, 800);
  using _environment = installFakeEnvironment([], { settings: { branchNamingMode: "static" } });
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = appCss;
  using _css = { [Symbol.dispose]: () => css.remove() };
  using _state = answerRpc(WS_METHODS.machineMapSubscribe, () =>
    Stream.concat(Stream.make(JOINED), Stream.never),
  );
  const shared: Array<MachineMapShareSettingsInput> = [];
  using _share = answerRpc(
    WS_METHODS.machineMapShareSettings,
    (input: MachineMapShareSettingsInput) => {
      shared.push(input);
      const failed = shared.length === 1;
      return Effect.succeed(failed ? { shared: false, failed } : { shared: true });
    },
  );
  let refuses = false;
  using _save = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { readonly patch: ServerSettingsPatch }) =>
      refuses
        ? Effect.fail(new ServerSettingsError({ settingsPath: "/test", operation: "write-file" }))
        : Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...patch }),
  );
  await using _app = await openApp("/settings/worktrees");

  const prefix = page.getByRole("textbox", { name: "Branch prefix" });
  await userEvent.fill(prefix, "for-all");
  await userEvent.tab();
  const saved = {
    server: ["branchNamePrefix"],
    serverValues: { branchNamePrefix: "for-all" },
    client: {},
  };
  const notice = page.getByText("Not shared: Branch name prefix").first();
  await expect.element(notice).toBeVisible();
  expect(shared).toEqual([saved]);
  await page.getByRole("button", { name: "Try again" }).first().click();
  await vi.waitFor(() => expect(shared).toEqual([saved, saved]));
  await expect.element(notice).not.toBeInTheDocument();

  // No server saved this one, so there is nothing to share.
  refuses = true;
  await userEvent.fill(prefix, "refused");
  await userEvent.tab();
  await expect.element(page.getByText("Setting not saved").first()).toBeVisible();
  expect(shared).toHaveLength(2);
});
