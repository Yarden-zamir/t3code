import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { groupStart, startSelection } from "./forkAccounts.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const projectId = ProjectId.make("project");
type State =
  | "ready"
  | "full"
  | "unknown"
  | "checking"
  | "signed out"
  | "off"
  | "off here"
  | "not installed";
const account = (name: string, state: State) =>
  ({
    instanceId: id(name),
    driver: claude,
    enabled: state !== "off",
    installed: state !== "not installed" && state !== "checking",
    status: state === "checking" ? "warning" : "ready",
    auth: {
      status:
        { "signed out": "unauthenticated", unknown: "unknown", checking: "unknown" }[
          state as string
        ] ?? "authenticated",
    },
    models: [],
    usageLimits: {
      checkedAt: "2026-01-01T12:00:00.000Z",
      windows: [
        { id: "five_hour", kind: "session", label: "", usedPercent: state === "full" ? 100 : 5 },
      ],
    },
  }) as unknown as ServerProvider;

/** A machine with these accounts, all in one group, or only those that `grouped` names. */
const machine = (states: Record<string, State>, grouped = Object.keys(states)) => ({
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    instanceRollover: {
      enabled: false,
      groups: [
        { id: InstanceRolloverGroupId.make("g"), name: "Claude", instanceIds: grouped.map(id) },
      ],
    },
    providerInstances: Object.fromEntries(
      Object.entries(states).map(([name, state]) => [
        id(name),
        { driver: claude, enabled: state !== "off" },
      ]),
    ),
    projectSettingsOverrides: {
      [projectId]: {
        providerInstances: Object.fromEntries(
          Object.entries(states).flatMap(([name, state]) =>
            state === "off here" ? [[id(name), { enabled: false }]] : [],
          ),
        ),
      },
    },
  },
  providers: Object.entries(states).map(([name, state]) => account(name, state)),
  projectId,
});

it.each<[string, ReturnType<typeof machine>, string, string]>([
  ["the first account", machine({ a: "ready", b: "ready" }), "b", "a"],
  ["a full one, because limits do not count", machine({ a: "full", b: "ready" }), "b", "a"],
  ["the next after one that is off", machine({ a: "off", b: "ready" }), "a", "b"],
  ["the next after one that is off here", machine({ a: "off here", b: "ready" }), "a", "b"],
  ["the next after a signed-out one", machine({ a: "signed out", b: "ready" }), "a", "b"],
  ["the next after one not installed", machine({ a: "not installed", b: "ready" }), "a", "b"],
  ["one signed in for certain first", machine({ a: "unknown", b: "ready" }), "a", "b"],
  ["one that may be signed in next", machine({ a: "signed out", b: "unknown" }), "a", "b"],
  ["one signed in, however full", machine({ a: "unknown", b: "full" }), "a", "b"],
  ["an installed one before one that is checked", machine({ a: "checking", b: "ready" }), "a", "b"],
  ["itself while none is ready", machine({ a: "signed out", b: "off" }), "b", "b"],
  ["itself outside every group", machine({ a: "ready", b: "ready" }, ["a"]), "b", "b"],
  ["itself without any group", machine({ a: "ready", b: "ready" }, []), "b", "b"],
])("starts a group on %s", (_, place, instanceId, expected) => {
  expect(groupStart(place, id(instanceId))).toBe(expected);
});

it("changes only the account of a remembered selection", () => {
  const place = machine({ a: "ready", b: "ready" });
  const selection = {
    instanceId: id("b"),
    model: "opus",
    options: [{ id: "effort", value: "max" }],
  };
  expect(startSelection(place, projectId, selection)).toEqual({ ...selection, instanceId: "a" });
  // Without a group, and before the machine answers, it is the very same one.
  expect(startSelection(machine({ b: "ready" }, []), projectId, selection)).toBe(selection);
  expect(startSelection(null, projectId, selection)).toBe(selection);
});
