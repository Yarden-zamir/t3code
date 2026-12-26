import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { onePhoneListPerGroup } from "./accountPicker.ts";
import { accountMenu } from "./accountRow.ts";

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
const place = (enabled = false) => ({
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    instanceRollover: {
      enabled,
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
});
const lists = providers.map(({ instanceId }) => ({
  providerKey: instanceId as string,
  providerLabel: instanceId.toUpperCase(),
  models: (instanceId === "second" ? ["haiku"] : ["haiku", "opus"]).map((model) => ({
    providerLabel: instanceId.toUpperCase(),
    selection: { instanceId, model },
    isDefault: model === "haiku",
  })),
}));

it("lists a group once, under its name and the account in use", () => {
  const listed = (selected?: string) =>
    onePhoneListPerGroup(place(), lists, selected === undefined ? undefined : id(selected)).map(
      ({ providerKey, providerLabel }) => `${providerLabel}: ${providerKey}`,
    );
  expect(listed("office")).toEqual(["Claude: first", "OFFICE: office"]);
  // A thread on another account of the group keeps it when the group is picked again.
  expect(listed("second")).toEqual(["Claude: second", "OFFICE: office"]);
  const ungrouped = { ...place(), settings: DEFAULT_SERVER_SETTINGS };
  expect(onePhoneListPerGroup(ungrouped, lists, id("second"))).toBe(lists);
});

it("still lists a group whose saved account is off", () => {
  const off = providers.map((provider) =>
    provider.instanceId === "second" ? { ...provider, enabled: false } : provider,
  );
  // The entries of a web picker follow the project already, so the place names none.
  const { settings } = place();
  const listed = onePhoneListPerGroup({ settings, providers: off }, lists, id("second"));
  expect(listed.map(({ providerKey }) => providerKey)).toEqual(["first", "office"]);
});

it("shows the state of each account, and a choice picks that provider instance", () => {
  const picked: Array<object> = [];
  const menu = (selected: string, enabled = false) =>
    accountMenu(
      {
        ...place(enabled),
        selection: { instanceId: id(selected), model: "opus" },
        lists,
        now: 0,
        locale: "en",
        resolve: mSource,
      },
      ({ selection }) => picked.push(selection),
    );
  const row = menu("first")!;
  expect(row.value).toBe("FIRST (Full)");
  expect(row.choices.map((it) => [it.label, it.description, it.disabled])).toEqual([
    ["FIRST", "Full", false],
    ["SECOND", "Ready", false],
    ["THIRD", "Signed out", true],
  ]);
  for (const choice of row.choices.slice(0, 2)) choice.onPress();
  // The account in use stays, and one without the model offers its default one.
  expect(picked).toEqual([{ instanceId: "second", model: "haiku" }]);
  expect(menu("first", true)!.choices[0]!.description).toBe(
    "Full. Goes on with the next account when full.",
  );
  expect(menu("office")).toBeUndefined();
});
