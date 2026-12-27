import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { onePerGroup } from "./accountPicker.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const account = (name: string, state: "ready" | "full" | "signed-out" = "ready") =>
  ({
    instanceId: id(name),
    driver: claude,
    displayName: name.toUpperCase(),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: state === "signed-out" ? "unauthenticated" : "authenticated" },
    models: [],
    usageLimits: {
      checkedAt: "2026-01-01T12:00:00.000Z",
      windows: [
        { id: "five_hour", kind: "session", label: "", usedPercent: state === "full" ? 100 : 5 },
      ],
    },
  }) as unknown as ServerProvider;
const providers = [
  account("first", "full"),
  account("second"),
  account("third", "signed-out"),
  account("office"),
];
const place = {
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    instanceRollover: {
      enabled: false,
      groups: [
        {
          id: InstanceRolloverGroupId.make("g"),
          name: "Claude",
          instanceIds: ["first", "second", "third"].map(id),
        },
      ],
    },
    providerInstances: Object.fromEntries(
      providers.map(({ instanceId }) => [instanceId, { driver: claude, enabled: true }]),
    ),
  },
  providers,
  projectId: null,
};
const entries = providers.map(({ instanceId }) => ({
  instanceId,
  displayName: instanceId.toUpperCase(),
}));

it("lists a group once, under its name and the account in use", () => {
  const listed = (selected: string) =>
    onePerGroup(place, entries, [id(selected)]).map(
      ({ instanceId, displayName }) => `${displayName}: ${instanceId}`,
    );
  expect(listed("office")).toEqual(["Claude: first", "OFFICE: office"]);
  // A thread on another account of the group keeps it when the group is picked again.
  expect(listed("second")).toEqual(["Claude: second", "OFFICE: office"]);
  const ungrouped = { ...place, settings: DEFAULT_SERVER_SETTINGS };
  expect(onePerGroup(ungrouped, entries, [id("second")])).toBe(entries);
});

it("still lists a group whose saved account is off", () => {
  const off = providers.map((provider) =>
    provider.instanceId === "second" ? { ...provider, enabled: false } : provider,
  );
  // The entries of a picker follow the project already, so the place names none.
  const listed = onePerGroup({ settings: place.settings, providers: off }, entries, [id("second")]);
  expect(listed.map(({ instanceId }) => instanceId)).toEqual(["first", "office"]);
});
