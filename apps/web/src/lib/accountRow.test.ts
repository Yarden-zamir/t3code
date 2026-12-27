import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import { accountRow } from "./accountRow";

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
it("shows the state of each account, and what happens when the one in use is full", () => {
  const row = (selected: string, enabled = false) =>
    accountRow({
      ...place(enabled),
      selection: { instanceId: id(selected), model: "opus" },
      now: 0,
      timeOf: (iso) => iso,
      resolve: mSource,
    });
  const { current, accounts, note } = row("first")!;
  expect([current.name, current.status, note]).toEqual(["FIRST", "Full", undefined]);
  expect(accounts.map((it) => [it.name, it.status, it.canRun])).toEqual([
    ["FIRST", "Full", true],
    ["SECOND", "Ready", true],
    ["THIRD", "Signed out", false],
  ]);
  expect(row("first", true)!.note).toBe("Goes on with the next account when full.");
  expect(row("office")).toBeUndefined();
});
