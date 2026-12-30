import { type ClientMachine, MachineId } from "@t3tools/contracts/machineMap";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { DeviceMachineList } from "./deviceInvite.ts";
import {
  deviceTokenCandidates,
  EMPTY_LIST_MESSAGE,
  TOKEN_REFUSED_MESSAGE,
  REPAIRING_MESSAGE,
  NO_ACCESS_MESSAGE,
  clearedByMachineList,
  firstDeviceList,
  isRefusedSession,
  planMachineSync,
  repairDelayMs,
  sessionRepairRequests,
} from "./appTokenClient.ts";

const mac = { id: MachineId.make("mac"), name: "Mac", origin: "https://mac.example.com" };
const vps = { id: MachineId.make("vps"), name: "VPS", origin: "https://vps.example.com" };
const macEnvironment = EnvironmentId.make("environment-mac");
const vpsEnvironment = EnvironmentId.make("environment-vps");

describe("planMachineSync", () => {
  it("clears stale list errors even for offline and disabled machines", () => {
    expect(clearedByMachineList(TOKEN_REFUSED_MESSAGE, false)).toBe(true);
    expect(clearedByMachineList(EMPTY_LIST_MESSAGE, false)).toBe(true);
    expect(clearedByMachineList(NO_ACCESS_MESSAGE, false)).toBe(false);
    expect(clearedByMachineList(NO_ACCESS_MESSAGE, true)).toBe(true);
    expect(clearedByMachineList(REPAIRING_MESSAGE, true)).toBe(false);
  });

  it("pairs a listed machine that no environment reaches, and disables an unlisted one", () => {
    const plan = planMachineSync({
      machines: [vps],
      saved: [{ environmentId: macEnvironment, origin: mac.origin, enabled: true }],
      disabledByRepair: new Set(),
    });
    expect(plan.pair).toEqual([vps]);
    expect(plan.disable).toEqual([macEnvironment]);
    expect(plan.repairOrigins.size).toBe(0);
    expect(plan.enable).toEqual([]);
  });

  it("never disables a saved machine while the list is empty", () => {
    const plan = planMachineSync({
      machines: [],
      saved: [{ environmentId: macEnvironment, origin: mac.origin, enabled: true }],
      disabledByRepair: new Set(),
    });
    expect(plan).toEqual({
      pair: [],
      offline: [],
      disable: [],
      enable: [],
      repairOrigins: new Map(),
    });
  });

  it("enables again only the environments that the repair disabled", () => {
    const plan = planMachineSync({
      machines: [mac, vps],
      saved: [
        { environmentId: macEnvironment, origin: mac.origin, enabled: false },
        { environmentId: vpsEnvironment, origin: vps.origin, enabled: false },
      ],
      disabledByRepair: new Set([macEnvironment]),
    });
    expect(plan.enable).toEqual([macEnvironment]);
    expect(plan.repairOrigins).toEqual(new Map([[macEnvironment, mac.origin]]));
    expect(plan.pair).toEqual([]);
  });
});

it.effect("resumes a refused session once when its machine list recovers", () =>
  Effect.gen(function* () {
    const saved = [{ environmentId: vpsEnvironment, origin: vps.origin, enabled: true }];
    const plan = (machines: ReadonlyArray<ClientMachine>) =>
      planMachineSync({ machines, saved, disabledByRepair: new Set() }).repairOrigins;
    const origins = yield* SubscriptionRef.make(plan([]));
    const refused = { phase: "blocked", lastFailure: { reason: "authentication" } };
    const state = yield* SubscriptionRef.make(refused);
    const repairs: string[] = [];
    yield* sessionRepairRequests(
      vpsEnvironment,
      SubscriptionRef.changes(state),
      SubscriptionRef.changes(origins),
    ).pipe(
      Stream.runForEach((origin) =>
        Effect.sync(() => {
          repairs.push(origin);
        }),
      ),
      Effect.forkScoped,
    );
    yield* TestClock.adjust(0);
    yield* SubscriptionRef.set(origins, plan([{ ...vps, online: false }]));
    yield* TestClock.adjust(0);
    expect(repairs).toEqual([]);
    yield* SubscriptionRef.set(origins, plan([vps]));
    yield* TestClock.adjust(0);
    expect(repairs).toEqual([vps.origin]);
    yield* SubscriptionRef.set(origins, plan([vps, mac]));
    yield* TestClock.adjust(0);
    expect(repairs).toEqual([vps.origin]);
    yield* SubscriptionRef.set(state, { phase: "blocked", lastFailure: { reason: "permission" } });
    yield* TestClock.adjust(0);
    yield* SubscriptionRef.set(origins, plan([]));
    yield* SubscriptionRef.set(origins, plan([vps]));
    yield* TestClock.adjust(0);
    expect(repairs).toEqual([vps.origin]);
    yield* SubscriptionRef.set(state, refused);
    yield* TestClock.adjust(0);
    expect(repairs).toEqual([vps.origin, vps.origin]);
  }),
);

describe("repairDelayMs", () => {
  it("grows from 30 seconds and stops at 10 minutes", () => {
    expect(repairDelayMs(1)).toBe(30_000);
    expect(repairDelayMs(2)).toBe(60_000);
    expect(repairDelayMs(20)).toBe(600_000);
  });
});

describe("isRefusedSession", () => {
  it("repairs a refused session, not a pause or a retry", () => {
    expect(isRefusedSession({ phase: "blocked", lastFailure: { reason: "authentication" } })).toBe(
      true,
    );
    // The pause keeps the session: the machine answers it as a transient failure (MM-718).
    expect(
      isRefusedSession({ phase: "backoff", lastFailure: { reason: "remote-unavailable" } }),
    ).toBe(false);
    expect(isRefusedSession({ phase: "blocked", lastFailure: { reason: "permission" } })).toBe(
      false,
    );
    expect(isRefusedSession({ phase: "connecting", lastFailure: null })).toBe(false);
    // A new pairing does not set a wrong clock right.
    expect(
      isRefusedSession({
        phase: "blocked",
        lastFailure: { reason: "authentication", failureCause: "clock_skew" },
      }),
    ).toBe(false);
  });
});

describe("deviceTokenCandidates", () => {
  it("asks with the token at the address of kitshn, else with each token once, newest first", () => {
    const rule = (origin: string, clientId: string) => ({
      origin,
      headers: [
        { name: "CF-Access-Client-Id", value: clientId },
        { name: "CF-Access-Client-Secret", value: "secret" },
      ],
    });
    const kitshn = "https://kitshn.example.com";
    const rules = [
      rule(mac.origin, "portal.access"),
      rule(kitshn, "device.access"),
      rule(vps.origin, "portal.access"),
      { origin: "https://other.example.com", headers: [] },
    ];
    const ids = (isKitshn: (origin: string) => boolean) =>
      deviceTokenCandidates(rules, isKitshn).map(({ origin, token }) => [origin, token.clientId]);
    expect(ids((origin) => origin === kitshn)).toEqual([[kitshn, "device.access"]]);
    expect(ids(() => false)).toEqual([
      [vps.origin, "portal.access"],
      [kitshn, "device.access"],
    ]);
  });
});

describe("firstDeviceList", () => {
  it("reports the refusal of the phone's token, not the empty list of an older one", async () => {
    const newest = {
      origin: "https://kitshn.example.com",
      token: { clientId: "new", clientSecret: "a" },
    };
    const older = { origin: mac.origin, token: { clientId: "old", clientSecret: "b" } };
    const read = (answer: DeviceMachineList) => (_url: string, token: { clientId: string }) =>
      Promise.resolve<DeviceMachineList>(
        token.clientId === "new" ? answer : { _tag: "machines", machines: [] },
      );
    const ask = (answer: DeviceMachineList) =>
      firstDeviceList([newest, older], () => "https://kitshn.example.com/m", read(answer));
    expect(await ask({ _tag: "refused" })).toEqual({ _tag: "refused" });
    expect(await ask({ _tag: "unreachable" })).toEqual({ _tag: "none" });
  });

  it("falls through an old portal token's empty list to the device token's machines", async () => {
    const portal = { clientId: "portal.access", clientSecret: "a" };
    const device = { clientId: "device.access", clientSecret: "b" };
    const answer = await firstDeviceList(
      [
        { origin: mac.origin, token: portal },
        { origin: "https://kitshn.example.com", token: device },
      ],
      () => "https://kitshn.example.com/device/machines",
      async (_url, token) => ({
        _tag: "machines",
        machines: token.clientId === device.clientId ? [vps] : [],
      }),
    );
    expect(answer).toMatchObject({ _tag: "machines", token: device, machines: [vps] });
  });
});
