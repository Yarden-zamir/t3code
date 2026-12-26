import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { ACCOUNT_OPTION_ID, onNamedAccount, withoutNamedAccount } from "./forkAccountOption.ts";
import { resolveAccountSelection } from "./forkAccounts.ts";
import { normalizeSelectionOptions } from "./model.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const project = ProjectId.make("project");
const now = Date.parse("2026-01-01T12:00:00Z");

type State = "ready" | "full" | "signed-out" | "unknown";
const effort = (...levels: ReadonlyArray<string>) => ({
  id: "effort",
  label: "Effort",
  type: "select",
  options: levels.map((id) => ({ id, label: id })),
});
const account = (name: string, state: State, model = "opus", levels = ["high", "max"]) =>
  ({
    instanceId: id(name),
    driver: claude,
    enabled: true,
    installed: true,
    status: "ready",
    auth: {
      status:
        { "signed-out": "unauthenticated", unknown: "unknown" }[state as string] ?? "authenticated",
    },
    models: [{ slug: model, capabilities: { optionDescriptors: [effort(...levels)] } }],
    usageLimits: {
      checkedAt: "2026-01-01T12:00:00.000Z",
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: state === "full" ? 100 : 5,
          resetsAt: "2026-01-01T18:00:00.000Z",
        },
      ],
    },
  }) as unknown as ServerProvider;

const [ready, full] = [account("a", "ready"), account("a", "full")];
const [b, c] = [account("b", "ready"), account("c", "ready")];
const signedOut = account("b", "signed-out");
const haiku = account("b", "ready", "haiku");
const noMax = account("b", "ready", "opus", ["high"]);

interface Case {
  readonly selected?: string;
  readonly named?: string;
  readonly own?: string;
  readonly started?: boolean;
  readonly model?: string;
  readonly effort?: string;
  readonly off?: string;
  readonly ungrouped?: true;
}
/** Where a selection of the group "a, b, c" runs, or "account: obstacle" when it is refused. */
const resolve = (providers: ReadonlyArray<ServerProvider>, input: Case) => {
  const resolved = resolveAccountSelection({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      instanceRollover: {
        enabled: false,
        groups:
          input.ungrouped === true
            ? []
            : [
                {
                  id: InstanceRolloverGroupId.make("g"),
                  name: "Claude",
                  instanceIds: providers.map(({ instanceId }) => instanceId),
                },
              ],
      },
      providerInstances: Object.fromEntries(
        ["a", "b", "c", "other"].map((name) => [id(name), { driver: claude, enabled: true }]),
      ),
      projectSettingsOverrides:
        input.off === undefined
          ? {}
          : { [project]: { providerInstances: { [id(input.off)]: { enabled: false } } } },
    },
    providers,
    projectId: project,
    now,
    ...(input.own === undefined
      ? {}
      : { own: { instanceId: id(input.own), started: input.started === true } }),
    selection: {
      instanceId: id(input.selected ?? "a"),
      model: input.model ?? "opus",
      options: [
        { id: "effort", value: input.effort ?? "high" },
        // An option that no account offers is a stale one and stops nobody.
        { id: "stale", value: "x" },
        ...(input.named === undefined ? [] : [{ id: ACCOUNT_OPTION_ID, value: input.named }]),
      ],
    },
  });
  if ("refused" in resolved) return `${resolved.refused}: ${resolved.obstacle}`;
  expect(resolved.selection.options?.map(({ id }) => id)).toEqual(["effort", "stale"]);
  return resolved.selection.instanceId;
};

describe("the account that a selection runs on", () => {
  it.each<[string, ReadonlyArray<ServerProvider>, Case, string]>([
    ["A new thread takes the first account with room", [ready, b, c], { selected: "b" }, "a"],
    ["A new thread passes a full and a signed-out one", [full, signedOut, c], {}, "c"],
    ["A new thread passes one that is off here", [ready, b], { off: "a" }, "b"],
    ["none has room: the first full one", [full, account("b", "full")], { selected: "b" }, "a"],
    [
      "none has room: not a signed-out one",
      [account("a", "signed-out"), account("b", "full")],
      {},
      "b",
    ],
    [
      "an unknown sign-in goes before a signed-out one",
      [signedOut, account("a", "unknown")],
      {},
      "a",
    ],
    ["nobody lists the model: the stored one", [ready, b], { selected: "b", model: "custom" }, "b"],

    ["A: a started thread keeps its account", [ready, b], { own: "b", started: true }, "b"],
    ["A: also a full one", [ready, account("b", "full")], { own: "b", started: true }, "b"],
    ["A: a named account moves it", [ready, b], { own: "b", started: true, named: "a" }, "a"],
    ["A: another group moves it", [full, b], { own: "other", started: true }, "b"],
    ["A: one without a turn stays while it has room", [ready, b], { own: "b" }, "b"],
    ["A: and else follows its group", [ready, account("b", "full")], { own: "b" }, "a"],

    ["C: a named account wins", [ready, b, c], { named: "c" }, "c"],
    ["C: a full one is allowed on purpose", [full, b], { named: "a" }, "a"],
    ["C: not a signed-out one", [ready, signedOut], { named: "b" }, "b: signed-out"],
    ["C: not one that is off here", [ready, b], { named: "b", off: "b" }, "b: off"],
    ["C: not one without the model", [ready, haiku], { named: "b" }, "b: model"],
    ["C: not one that left the group", [ready, b], { named: "other" }, "other: not-in-group"],
    [
      "C: not when the group is gone",
      [ready, b],
      { named: "b", ungrouped: true },
      "b: not-in-group",
    ],
    [
      "C: its own account asks for nothing",
      [ready, signedOut],
      { own: "b", started: true, named: "b" },
      "b",
    ],

    ["D: only one with the model", [full, haiku, c], {}, "c"],
    ["D: only one with the options", [full, noMax, c], { effort: "max" }, "c"],
    ["D: also a named one", [full, noMax], { named: "b", effort: "max" }, "b: options"],
    [
      "without a group, an account is only itself",
      [ready, b],
      { selected: "b", ungrouped: true },
      "b",
    ],
  ])("%s", (_name, providers, input, expected) => {
    expect(resolve(providers, input)).toBe(expected);
  });

  it("B: a named account is dropped by all that remembers a selection", () => {
    const pick = {
      instanceId: id("a"),
      model: "opus",
      options: [
        { id: "effort", value: "max" },
        { id: ACCOUNT_OPTION_ID, value: "b" },
      ],
    };
    const stored = { ...pick, options: [{ id: "effort", value: "max" }] };
    expect(withoutNamedAccount(pick)).toEqual(stored);
    expect(onNamedAccount(pick)).toEqual({ ...stored, instanceId: "b" });
    // A list of models without the option, as defaults and schedules have, drops it too.
    const capabilities = ready.models[0]!.capabilities;
    expect(normalizeSelectionOptions(pick, claude, capabilities)).toEqual(stored);
  });
});
