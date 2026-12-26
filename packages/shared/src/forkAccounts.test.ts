import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { ACCOUNT_OPTION_ID } from "./forkAccountOption.ts";
import { resolveAccountSelection } from "./forkAccounts.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const project = ProjectId.make("project");
const now = Date.parse("2026-01-01T12:00:00Z");

type State = "ready" | "full" | "signed-out" | "unknown";
const account = (name: string, state: State, models = ["opus"]) =>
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
    models: models.map((slug) => ({ slug })),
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

/** Where `selection` runs, with every account in one group, in this order. */
const resolve = (
  providers: ReadonlyArray<ServerProvider>,
  selected: string,
  options: {
    readonly thread?: "new" | "prefer" | "started";
    readonly named?: string;
    readonly model?: string;
    readonly off?: string;
    readonly settings?: Partial<ServerSettings>;
  } = {},
) =>
  resolveAccountSelection({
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
        providers.map(({ instanceId }) => [instanceId, { driver: claude, enabled: true }]),
      ),
      ...(options.off === undefined
        ? {}
        : {
            projectSettingsOverrides: {
              [project]: { providerInstances: { [id(options.off)]: { enabled: false } } },
            },
          }),
      ...options.settings,
    },
    providers,
    projectId: project,
    thread: options.thread ?? "new",
    now,
    selection: {
      instanceId: id(selected),
      model: options.model ?? "opus",
      options: [
        { id: "effort", value: "high" },
        ...(options.named === undefined ? [] : [{ id: ACCOUNT_OPTION_ID, value: options.named }]),
      ],
    },
  });

describe("the account of a group", () => {
  const [full, signedOut] = [account("first", "full"), account("second", "signed-out")];
  const third = account("third", "ready");

  it("takes a new thread in the order of the group, whatever account is stored", () => {
    const ready = [account("first", "ready"), account("second", "ready")];
    expect(resolve(ready, "second").instanceId).toBe("first");
    expect(resolve([full, signedOut, third], "first").instanceId).toBe("third");
    // Only an account that offers the model has room for it, and one that is off never has.
    const other = account("second", "ready", ["haiku"]);
    expect(resolve([full, other, third], "first").instanceId).toBe("third");
    expect(resolve([full, other, third], "first", { model: "haiku" }).instanceId).toBe("second");
    expect(resolve(ready, "first", { off: "first" }).instanceId).toBe("second");
  });

  it("waits on the first account that can take the thread later, when none has room", () => {
    expect(resolve([full, account("second", "full")], "second").instanceId).toBe("first");
    expect(resolve([account("first", "signed-out"), account("second", "full")], "first")).toEqual({
      instanceId: "second",
      model: "opus",
      options: [{ id: "effort", value: "high" }],
    });
    // A provider that reports no sign-in works too, and a model that nobody lists stays put.
    expect(resolve([account("first", "unknown"), signedOut], "second").instanceId).toBe("first");
    const [one, two] = [account("first", "ready"), account("second", "ready")];
    expect(resolve([one, two], "second", { model: "custom" }).instanceId).toBe("second");
  });

  it("keeps a started thread where it is, and an agent's choice while that one has room", () => {
    const providers = [account("first", "ready"), account("second", "full"), third];
    expect(resolve(providers, "second", { thread: "started" }).instanceId).toBe("second");
    expect(resolve(providers, "third", { thread: "prefer" }).instanceId).toBe("third");
    expect(resolve(providers, "second", { thread: "prefer" }).instanceId).toBe("first");
  });

  it("follows the option Account, and drops one that is not in the group any more", () => {
    const providers = [account("first", "ready"), full, third];
    for (const thread of ["new", "prefer", "started"] as const) {
      expect(resolve(providers, "first", { thread, named: "third" })).toEqual({
        instanceId: "third",
        model: "opus",
        options: [{ id: "effort", value: "high" }],
      });
    }
    expect(resolve(providers, "third", { named: "removed" }).instanceId).toBe("first");
    expect(resolve(providers, "third", { named: "any" }).instanceId).toBe("first");
    // Without the group, the stored account is only itself.
    const settings = { instanceRollover: { enabled: true, groups: [] } };
    const alone = resolve(providers, "third", { named: "first", settings });
    expect(alone).toMatchObject({ instanceId: "third", options: [{ id: "effort" }] });
  });
});
