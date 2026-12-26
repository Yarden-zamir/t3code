import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { accountFits, accountFor } from "./forkAccounts.ts";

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
const FOLDER = "/work";
/** `provider` with the models that it offers in the folder of the thread. */
const inFolder = (provider: ServerProvider, model: string): ServerProvider => ({
  ...provider,
  workspaceSnapshots: [
    { cwd: FOLDER, models: account("x", "ready", model).models },
  ] as unknown as NonNullable<ServerProvider["workspaceSnapshots"]>,
});

interface Case {
  readonly selected?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly off?: string;
}
const inputOf = (providers: ReadonlyArray<ServerProvider>, input: Case) => ({
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    instanceRollover: {
      enabled: false,
      groups: [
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
  cwd: FOLDER,
  now,
  selection: {
    instanceId: id(input.selected ?? "a"),
    model: input.model ?? "opus",
    // An option that no account offers is an outdated one and stops nobody.
    options: [
      { id: "effort", value: input.effort ?? "high" },
      { id: "outdated", value: "x" },
    ],
  },
});

describe("the account that a new thread takes", () => {
  it.each<[string, ReadonlyArray<ServerProvider>, Case, string]>([
    ["the first with room, whatever is stored", [ready, b, c], { selected: "b" }, "a"],
    ["not a full, a signed-out or a disabled one", [full, signedOut, b, c], { off: "b" }, "c"],
    [
      "new: the first full one when none has room",
      [signedOut, full, account("c", "full")],
      {},
      "a",
    ],
    ["only one with the model", [full, account("b", "ready", "haiku"), c], {}, "c"],
    [
      "new: only one with the options",
      [full, account("b", "ready", "opus", ["high"]), c],
      { effort: "max" },
      "c",
    ],
    ["a model that nobody lists hinders none", [ready, b], { model: "custom" }, "a"],
    ["a model of the folder", [ready, inFolder(b, "local")], { model: "local" }, "b"],
    ["a known one before one without a catalog", [{ ...ready, models: [] }, b], {}, "b"],
    [
      "new: one of unknown sign-in when no other can",
      [signedOut, account("a", "unknown")],
      {},
      "a",
    ],
  ])("%s", (_name, providers, input, expected) => {
    expect(accountFor(inputOf(providers, input)).instanceId).toBe(expected);
  });

  it("does not exclude an account whose models are not known yet", () => {
    const providers = [inFolder(ready, "local"), b, { ...c, models: [] }];
    const fits = accountFits(inputOf(providers, { model: "local" }), [id("a"), id("b"), id("c")]);
    expect(fits.map(({ obstacle, isUnknown }) => [obstacle, isUnknown])).toEqual([
      [undefined, false],
      [undefined, true],
      [undefined, true],
    ]);
  });
});
