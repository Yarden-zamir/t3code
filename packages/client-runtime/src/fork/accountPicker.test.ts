import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ACCOUNT_OPTION_ID, isDisabledChoice } from "@t3tools/shared/forkAccountOption";
import { draftModelPickMatchesThread } from "@t3tools/shared/model";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { rememberModelOptions } from "../modelOptionMemory.ts";
import {
  modelFavoriteChanges,
  onePerGroup,
  pickerProviders,
  resolveModelPreferences,
} from "./accountPicker.ts";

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

/** The entries of the picker, each with the choices of "Account" as "name: state". */
const pickerFor = (
  providers: ReadonlyArray<ServerProvider>,
  selected: string,
  running: string | null | undefined,
) =>
  onePerGroup(
    pickerProviders({
      settings,
      providers,
      projectId: null,
      running: running == null ? running : id(running),
      now: Date.parse("2026-01-01T12:00:00Z"),
      resolve: mSource,
      timeOf: (iso) => iso.slice(11, 16),
    }),
    [id(selected)],
  ).map(({ instanceId, displayName, models }) => [
    displayName,
    instanceId,
    ...(models[0]?.capabilities?.optionDescriptors ?? []).flatMap((option) =>
      option.type === "select"
        ? option.options.map(
            (choice) =>
              `${choice.label}: ${choice.description}${isDisabledChoice(choice) ? " (disabled)" : ""}`,
          )
        : [],
    ),
  ]);

const picker = (
  providers: ReadonlyArray<ServerProvider>,
  selected: string,
  running: string | null = null,
) => pickerFor(providers, selected, running);

describe("a group in the model picker", () => {
  it("is one entry that says where a thread starts, and in what state each account is", () => {
    const [first, second, third] = [
      account("first", "full"),
      account("second"),
      account("third", "signed-out"),
    ];
    const providers = [first, second, third, account("office"), account("alone")];
    const choices = [
      "Any: Starts on SECOND now",
      "FIRST: Full until 18:00",
      "SECOND: Ready",
      "THIRD: Signed out (disabled)",
    ];
    expect(picker(providers, "alone")).toEqual([
      ["Claude", "first", ...choices],
      ["Work", "office"],
      ["ALONE", "alone"],
    ]);
    // Whichever account of the group is stored, the picker finds it and lists the group once.
    expect(picker(providers, "third")[0]).toEqual(["Claude", "third", ...choices]);
    // A default or a schedule means the group, so it cannot name an account.
    expect(pickerFor(providers, "first", undefined)[0]).toEqual(["Claude", "first"]);
  });

  it("says that no account has room, and names the account of a thread that runs", () => {
    const full = ["first", "second", "third", "office"].map((name) => account(name, "full"));
    const none = "Any, no room now: Starts on FIRST and waits until 18:00";
    expect(picker(full, "first").map((entry) => entry[2])).toEqual([
      none,
      "Any, no room now: Starts on OFFICE and waits until 18:00",
    ]);
    expect(picker(full, "second", "second")).toEqual([
      [
        "Claude",
        "second",
        "SECOND: This thread runs here",
        "FIRST: Full until 18:00",
        "THIRD: Full until 18:00",
      ],
      ["Work", "office", expect.any(String), expect.any(String)],
    ]);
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

  it("keeps a named account for its own thread only", () => {
    const named = [{ id: ACCOUNT_OPTION_ID, value: "second" }];
    const pick = { instanceId: id("first"), model: "opus", options: named };
    expect(rememberModelOptions({}, pick)).toEqual({});
    // Once the message is sent, the thread stores the account itself, and the draft is done.
    expect(draftModelPickMatchesThread(pick, { instanceId: id("second"), model: "opus" })).toBe(
      true,
    );
    expect(draftModelPickMatchesThread(pick, { instanceId: id("first"), model: "opus" })).toBe(
      false,
    );
  });
});
