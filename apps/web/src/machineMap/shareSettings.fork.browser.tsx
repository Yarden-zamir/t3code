import appCss from "~/index.css?inline";
import type {
  MachineMapClientState,
  MachineMapShareSettingsInput,
} from "@t3tools/contracts/machineMapClient";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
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

it("a save for all environments shares its own value, and shows while kitshn did not take it", async () => {
  await page.viewport(1100, 800);
  using _environment = installFakeEnvironment([], { settings: { branchNamingMode: "static" } });
  const css = document.head.appendChild(document.createElement("style"));
  css.textContent = appCss;
  using _css = { [Symbol.dispose]: () => css.remove() };
  using _save = answerRpc(
    WS_METHODS.serverUpdateSettings,
    ({ patch }: { readonly patch: ServerSettingsPatch }) =>
      Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...patch }),
  );
  const states = Effect.runSync(Queue.unbounded<MachineMapClientState>());
  Effect.runSync(Queue.offer(states, JOINED));
  using _state = answerRpc(WS_METHODS.machineMapSubscribe, () => Stream.fromQueue(states));
  const shared: Array<MachineMapShareSettingsInput> = [];
  using _share = answerRpc(
    WS_METHODS.machineMapShareSettings,
    (input: MachineMapShareSettingsInput) => {
      shared.push(input);
      return Effect.succeed({ shared: true });
    },
  );
  await using _app = await openApp("/settings/worktrees");

  const prefix = page.getByRole("textbox", { name: "Branch prefix" });
  await userEvent.fill(prefix, "for-all");
  await userEvent.tab();
  await vi.waitFor(() => expect(shared).toHaveLength(1));
  expect(shared[0]).toEqual({
    server: ["branchNamePrefix"],
    serverValues: { branchNamePrefix: "for-all" },
    client: {},
  });

  const note = page.getByText("1 setting not shared yet");
  await expect.element(note).not.toBeInTheDocument();
  const waiting = { ...JOINED, unshared: { server: ["branchNamePrefix"], client: [] } };
  Effect.runSync(Queue.offer(states, waiting));
  await expect.element(note).toBeVisible();
  await expect.element(page.getByLabelText("Not shared yet")).toBeVisible();
  Effect.runSync(Queue.offer(states, JOINED));
  await expect.element(note).not.toBeInTheDocument();
});
