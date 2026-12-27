import {
  type AccountPlan,
  type AccountSharing,
  InstanceRolloverGroupId,
} from "@t3tools/contracts/forkInstanceRollover";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import { type AccountLook, accountsView, createAccountLooker } from "./accounts.ts";

const id = (value: string) => ProviderInstanceId.make(value);
const claude = ProviderDriverKind.make("claudeAgent");
const now = Date.parse("2026-01-01T12:00:00Z");
const until = "2026-01-01T18:00:00.000Z";
const provider = (name: string, state: "ready" | "full" | "signed-out" = "ready", model = "opus") =>
  ({
    instanceId: id(name),
    driver: claude,
    displayName: name.toUpperCase(),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: state === "signed-out" ? "unauthenticated" : "authenticated" },
    models: [{ slug: model }],
    usageLimits: {
      checkedAt: until,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: state === "full" ? 100 : 5,
          resetsAt: until,
        },
      ],
    },
  }) as unknown as ServerProvider;

const accounts = (
  providers: ReadonlyArray<ServerProvider>,
  options: {
    readonly on?: boolean;
    readonly starts?: string;
    readonly sharing?: ReadonlyArray<AccountSharing>;
    readonly os?: "linux" | "windows";
    readonly fullStartHint?: string;
  } = {},
) =>
  accountsView({
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      instanceRollover: {
        enabled: options.on ?? true,
        groups: [
          {
            id: InstanceRolloverGroupId.make("g"),
            name: "Claude",
            instanceIds: providers.map(({ instanceId }) => instanceId),
          },
        ],
      },
      providerInstances: Object.fromEntries(
        providers.map(({ instanceId }) => [instanceId, { driver: claude }]),
      ),
    },
    providers,
    sharing: options.sharing ?? [],
    start: options.starts === undefined ? null : { instanceId: id(options.starts), model: "opus" },
    now,
    timeOf: (iso) => iso.slice(11, 16),
    os: options.os ?? "linux",
    ...(options.fullStartHint === undefined ? {} : { fullStartHint: options.fullStartHint }),
  }).groups[0]!.rows;
/** Each row as "name | status | hint", as a person reads it. */
const rows = (...input: Parameters<typeof accounts>) =>
  accounts(...input).map((row) => [row.name, mSource(row.status), mSource(row.hint)].join(" | "));

describe("the accounts page", () => {
  it("says where new threads go now, which account is full and until when", () => {
    const providers = [
      provider("first", "full"),
      provider("second", "signed-out"),
      provider("third"),
    ];
    expect(rows(providers, { starts: "first" })).toEqual([
      "FIRST | Full until 18:00 | 5-hour limit used up",
      "SECOND | Signed out | Not used until you sign in",
      "THIRD | Ready | Takes new threads while FIRST is full",
    ]);
    // Nothing takes over while the switch is off, and the page must not say so.
    expect(rows(providers, { starts: "first", on: false })).toEqual([
      "FIRST | Full until 18:00 | New threads start here and wait",
      "SECOND | Signed out | Not used until you sign in",
      "THIRD | Ready | Used when you choose it for a thread",
    ]);
    expect(rows([provider("first"), provider("second")], { starts: "first" })).toEqual([
      "FIRST | Ready | New threads start here now",
      "SECOND | Ready | Takes over when another account is full",
    ]);
  });

  it("names the account that the switch takes, by the model of new threads", () => {
    const [first, second] = [provider("first", "full"), provider("second", "ready", "haiku")];
    expect(rows([first, second, provider("third")], { starts: "first" }).slice(1)).toEqual([
      "SECOND | Ready | Takes over when another account is full",
      "THIRD | Ready | Takes new threads while FIRST is full",
    ]);
    // A limit of one model stops new threads on it, while the account still has room for others.
    const opus = { id: "seven_day_opus", kind: "weekly", label: "Opus", usedPercent: 100 } as const;
    const usageLimits = { checkedAt: until, windows: [{ ...opus, resetsAt: until }] };
    const opusOut = { ...provider("first"), usageLimits };
    expect(rows([opusOut, provider("second")], { starts: "first" })).toEqual([
      "FIRST | Full until 18:00 | Its limit for opus is used up",
      "SECOND | Ready | Takes new threads while FIRST is full",
    ]);
    // It stays full until the last of them resets, and nobody knows when while one names no time.
    const session = {
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 100,
    } as const;
    const both = (resetsAt?: string) => ({
      ...opusOut,
      usageLimits: {
        checkedAt: until,
        windows: [
          { ...session, resetsAt: until },
          { ...opus, ...(resetsAt === undefined ? {} : { resetsAt }) },
        ],
      },
    });
    expect(rows([both("2026-01-01T21:30:00.000Z")], { starts: "first" })).toEqual([
      "FIRST | Full until 21:30 | New threads start here and wait",
    ]);
    expect(rows([both()], { starts: "first" })).toEqual([
      "FIRST | Full | New threads start here and wait",
    ]);
  });

  it("names no other account where a group starts on one, also while that one is full", () => {
    const full = [provider("first", "full"), provider("second")];
    expect(rows(full, { starts: "first", fullStartHint: "New threads start here" })).toEqual([
      "FIRST | Full until 18:00 | New threads start here",
      "SECOND | Ready | Takes over when another account is full",
    ]);
  });

  it("offers to share files again, but not on Windows, which shares none", () => {
    const shares = (os: "linux" | "windows") =>
      accounts([provider("first"), provider("second")], { os }).map(({ actions }) =>
        actions.some((action) => action.id === "share"),
      );
    expect(shares("linux")).toEqual([false, true]);
    expect(shares("windows")).toEqual([false, false]);
  });

  it("warns when an account does not share what a switch needs", () => {
    const sharing = (
      ...parts: ReadonlyArray<AccountSharing["parts"][number]>
    ): ReadonlyArray<AccountSharing> => [{ instanceId: id("second"), firstName: "FIRST", parts }];
    const second = (parts: ReadonlyArray<AccountSharing>) =>
      rows([provider("first"), provider("second")], { sharing: parts })[1];
    expect(second(sharing({ part: "projects", state: "shared" }))).toContain("| Ready |");
    expect(second([{ ...sharing()[0]!, failed: "No access." }])).toBe(
      "SECOND | Ready, but its files could not be shared | No access.",
    );
    expect(second(sharing({ part: "projects", state: "own-conversations" }))).toBe(
      "SECOND | Ready, with its own conversations | A thread that moves here gets a copy of its messages",
    );
    expect(
      second(
        sharing(
          { part: "projects", state: "shared" },
          { part: "settings.json", state: "own", keptAs: "settings.json.before-t3" },
        ),
      ),
    ).toBe("SECOND | Ready, with its own settings | Hooks and permissions can differ from FIRST");
  });
});

it("shows only the answer to the last text that was typed", async () => {
  vi.useFakeTimers();
  const looks: Array<AccountLook> = [];
  const answers: Array<(plan: AccountPlan) => void> = [];
  const look = createAccountLooker({
    inspect: () =>
      new Promise((resolve) => {
        answers.push((plan) => resolve(AsyncResult.success(plan)));
      }),
    show: (next) => looks.push(next),
  });
  const plan = (folder: string): AccountPlan => ({
    folder,
    exists: false,
    firstName: "First",
    signedIn: null,
    parts: [],
  });
  look({ with: id("first"), name: "Wo" }, mSource);
  await vi.advanceTimersByTimeAsync(1000);
  look({ with: id("first"), name: "Work" }, mSource);
  await vi.advanceTimersByTimeAsync(1000);
  answers[1]!(plan("~/.claude_work"));
  answers[0]!(plan("~/.claude_wo"));
  await vi.advanceTimersByTimeAsync(0);
  expect(looks.at(-1)).toEqual({ kind: "plan", plan: plan("~/.claude_work") });
  vi.useRealTimers();
});
