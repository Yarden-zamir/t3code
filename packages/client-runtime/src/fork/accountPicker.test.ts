import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  modelFavoriteChanges,
  onePerGroup,
  pickerProviders,
  resolveModelPreferences,
} from "./accountPicker.ts";
import { accountRow } from "./accountRow.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";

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
    models: [{ slug: "opus", capabilities: null }],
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
const group = (name: string, ...accounts: ReadonlyArray<string>) => ({
  id: InstanceRolloverGroupId.make(name),
  name,
  instanceIds: accounts.map(id),
});
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  instanceRollover: {
    enabled: false,
    groups: [group("Claude", "first", "second", "third"), group("Work", "office")],
  },
  providerInstances: Object.fromEntries(
    ["first", "second", "third", "office", "alone"].map((name) => [
      id(name),
      { driver: claude, enabled: true },
    ]),
  ),
};

const now = Date.parse("2026-01-01T12:00:00Z");
const shownFor = (providers: ReadonlyArray<ServerProvider>, running: string | null) =>
  pickerProviders({
    settings,
    providers,
    projectId: null,
    running: running === null ? null : id(running),
    now,
  });
const picker = (
  providers: ReadonlyArray<ServerProvider>,
  selected: string,
  running: string | null = null,
) =>
  onePerGroup(shownFor(providers, running), [id(selected)]).map(({ instanceId, displayName }) => [
    displayName,
    instanceId,
  ]);

/** The row "Account": its value, then each account, with "*" for its own and "->" for a move. */
const row = (
  providers: ReadonlyArray<ServerProvider>,
  selected: string,
  running?: { readonly on: string; readonly status?: "running" },
) => {
  const shown = accountRow({
    config: { settings, providers },
    projectId: null,
    cwd: null,
    selection: { instanceId: id(selected), model: "opus" },
    thread:
      running === undefined
        ? null
        : {
            environmentId: EnvironmentId.make("environment"),
            id: ThreadId.make("thread"),
            modelSelection: { instanceId: id(running.on), model: "opus" },
            latestRun: null,
            itemCount: 1,
            forkedFrom: null,
            activeProviderThreadId: null,
            worktreePath: null,
            runtime:
              running.status === undefined
                ? null
                : ({ status: running.status } as unknown as EnvironmentThreadShell["runtime"]),
          },
    now,
    timeOf: (iso) => iso.slice(11, 16),
    resolve: mSource,
    move: () => Promise.reject(new Error("not asked")),
    onFailure: () => {},
  });
  return (
    shown && [
      shown.value,
      ...shown.accounts.map(
        ({ name, status, isOwn, onMove }) =>
          `${onMove ? "-> " : ""}${name}${isOwn ? "*" : ""}: ${status}`,
      ),
    ]
  );
};

describe("a group in the model picker", () => {
  const providers = [
    account("first", "full"),
    account("second"),
    account("third", "signed-out"),
    account("office"),
    account("alone"),
  ];

  it("is one entry, whichever account of it is stored", () => {
    const others = [
      ["Work", "office"],
      ["ALONE", "alone"],
    ];
    expect(picker(providers, "alone")).toEqual([["Claude", "second"], ...others]);
    expect(picker(providers, "third")).toEqual([["Claude", "third"], ...others]);
    const once = onePerGroup(shownFor(providers, null), [id("first")]);
    expect(onePerGroup(once, [id("office")])).toBe(once);
    expect(picker(providers, "alone", "second")).toEqual([["Claude", "second"], ...others]);
  });

  it("says where a new thread starts, and offers no choice", () => {
    const states = ["FIRST: Full until 18:00", "SECOND: Ready", "THIRD: Signed out"];
    expect(row(providers, "first")).toEqual(["Starts on SECOND now", ...states]);
    expect(row(providers, "office")).toBeUndefined();
    expect(row(providers, "alone")).toBeUndefined();
    const full = ["first", "second", "third", "office"].map((name) => account(name, "full"));
    expect(row(full, "office")).toEqual([
      "No room now, waits until 18:00",
      "OFFICE: Full until 18:00",
    ]);
  });

  it("offers a started thread the accounts that can take it, while no turn runs", () => {
    const accounts = [account("first"), ...providers.slice(1)];
    const on = "second";
    expect(row(accounts, "first", { on })).toEqual([
      "SECOND",
      "-> FIRST: Ready",
      "SECOND*: Ready",
      "THIRD: Signed out",
    ]);
    const busy = row(accounts, "first", { on, status: "running" });
    expect(busy?.[1]).toBe("FIRST: Ready");
    // Another group is a new start there.
    expect(row(accounts, "first", { on: "alone" })?.[0]).toBe("Starts on FIRST now");
  });

  it("shares a favorite between the accounts of a group, and removes it from all", () => {
    const saved = { ...settings, favorites: [{ provider: id("second"), model: "opus" }] };
    const { favorites } = resolveModelPreferences(saved);
    expect(favorites.map(({ provider }) => provider)).toEqual(["first", "second", "third"]);
    const row = { provider: id("first"), model: "opus" };
    const changes = modelFavoriteChanges([], favorites, row, false);
    expect(changes.map(({ provider }) => provider)).toEqual(["first", "second", "third"]);
    expect(modelFavoriteChanges([], favorites, row, true)).toEqual([{ ...row, favorite: true }]);
  });
});
