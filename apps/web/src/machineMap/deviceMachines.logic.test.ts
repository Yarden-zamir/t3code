import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { MachineId } from "@t3tools/contracts/machineMap";
import { describe, expect, it } from "vite-plus/test";

import {
  applyDeviceList,
  attemptAfterRefusal,
  deviceSyncStep,
  LIST_EVENT_GAP_MS,
  LIST_INTERVAL_MS,
  listedOrigins,
  loadZoneRule,
  nextPairAttempt,
  PAIR_RETRY_MAX_MS,
  PAIR_RETRY_MIN_MS,
  type PairAttempt,
  pairsDue,
  planDeviceMachines,
  type SavedEnvironment,
  signsInAgain,
} from "./deviceMachines.logic";

const VPS = "https://t3-vps.example.com";
const MAC = "https://t3-mac.example.com";

const saved = (
  origin: string,
  phase: SavedEnvironment["phase"] = "connected",
): SavedEnvironment => ({
  environmentId: EnvironmentId.make(origin),
  origin,
  phase,
});

describe("planDeviceMachines", () => {
  it("pairs a new or refused managed machine and leaves a hand-saved one alone", () => {
    expect(
      planDeviceMachines({
        listed: [VPS, MAC],
        managed: new Set([VPS]),
        saved: [saved(VPS, "error"), saved(MAC)],
      }),
    ).toEqual({ keep: [VPS], pair: [VPS], remove: [] });
  });

  it("does not pair again with a machine that refuses the clock of this device", () => {
    const plan = (clockWrong: boolean) =>
      planDeviceMachines({
        listed: [VPS],
        managed: new Set([VPS]),
        saved: [{ ...saved(VPS, "error"), clockWrong }],
      }).pair;
    expect(plan(true)).toEqual([]);
    expect(plan(false)).toEqual([VPS]);
  });

  it("removes a managed machine that the list dropped, but nothing for an empty list", () => {
    const managed = new Set([VPS, MAC]);
    expect(
      planDeviceMachines({ listed: [VPS], managed, saved: [saved(VPS), saved(MAC)] }).remove,
    ).toEqual([{ origin: MAC, environmentId: EnvironmentId.make(MAC) }]);
    expect(planDeviceMachines({ listed: [], managed, saved: [saved(VPS)] }).remove).toEqual([]);
  });
});

describe("listedOrigins", () => {
  it("never adds this machine's own card a second time", () => {
    const machines = [
      { id: MachineId.make("mac"), name: "Mac", origin: `${MAC}/` },
      { id: MachineId.make("vps"), name: "VPS", origin: VPS },
    ];
    const originOf = (url: string) => URL.parse(url)?.origin ?? null;
    expect(listedOrigins(machines, "mac", originOf)).toEqual([VPS]);
    expect(listedOrigins(machines, null, originOf)).toEqual([MAC, VPS]);
  });
});

describe("deviceSyncStep", () => {
  const visible = { hidden: false, running: false, lastSyncAtMs: 0 } as const;

  it("syncs nothing while hidden, and syncs on the next event after a due interval", () => {
    const nowMs = LIST_INTERVAL_MS * 3;
    expect(deviceSyncStep({ ...visible, hidden: true, trigger: "tick", nowMs })).toBe("none");
    expect(deviceSyncStep({ ...visible, hidden: true, trigger: "event", nowMs })).toBe("none");
    expect(deviceSyncStep({ ...visible, trigger: "event", nowMs })).toBe("sync");
    expect(deviceSyncStep({ ...visible, trigger: "event", lastSyncAtMs: null, nowMs: 0 })).toBe(
      "sync",
    );
  });

  it("reads the list at most once per interval from the timer", () => {
    const due = { ...visible, trigger: "tick" } as const;
    expect(deviceSyncStep({ ...due, nowMs: LIST_INTERVAL_MS - 1 })).toBe("none");
    expect(deviceSyncStep({ ...due, nowMs: LIST_INTERVAL_MS })).toBe("sync");
  });

  it("does not read the list twice for a focus right after a visibility change", () => {
    const event = { ...visible, trigger: "event" } as const;
    expect(deviceSyncStep({ ...event, running: true, lastSyncAtMs: null, nowMs: 0 })).toBe("none");
    expect(deviceSyncStep({ ...event, nowMs: LIST_EVENT_GAP_MS - 1 })).toBe("none");
    expect(deviceSyncStep({ ...event, nowMs: LIST_EVENT_GAP_MS })).toBe("sync");
  });

  const attempt = (outcome: PairAttempt["outcome"], count: number): PairAttempt => ({
    outcome,
    count,
    atMs: 0,
  });
  const due = (last: PairAttempt | undefined, nowMs: number, offline: ReadonlyArray<string> = []) =>
    pairsDue({
      waiting: [VPS],
      offline: new Set(offline),
      attempts: new Map(last === undefined ? [] : [[VPS, last]]),
      nowMs,
    }).length > 0;

  it("pairs a machine that was never tried at once, but not one that the list shows offline", () => {
    expect(due(undefined, 0)).toBe(true);
    expect(due(undefined, 0, [VPS])).toBe(false);
  });

  it("keeps the long backoff for a machine that refuses this device, also when it refuses again", () => {
    expect(due(attempt("refused", 1), LIST_INTERVAL_MS - 1)).toBe(false);
    expect(due(attempt("refused", 1), LIST_INTERVAL_MS)).toBe(true);
    expect(due(attempt("refused", 2), LIST_INTERVAL_MS)).toBe(false);
    expect(due(attempt("refused", 9), PAIR_RETRY_MAX_MS)).toBe(true);

    const revoked = attempt("refused", 1);
    expect(attemptAfterRefusal(revoked, PAIR_RETRY_MAX_MS)).toBe(revoked);
    expect(signsInAgain(revoked)).toBe(false);
  });

  it("pairs at once when a machine is back and refuses the expired session", () => {
    // Failures to reach it while it was away do not count.
    const away = attempt("failed", 6);
    expect(due(away, PAIR_RETRY_MAX_MS - 1)).toBe(false);
    expect(attemptAfterRefusal(away, 1)).toBeUndefined();
    // The session of an earlier pairing expired.
    expect(attemptAfterRefusal(attempt("paired", 1), LIST_INTERVAL_MS)).toBeUndefined();
    expect(signsInAgain(undefined)).toBe(true);
  });

  it("does not loop when a machine refuses the session of a pairing that just worked", () => {
    const justPaired = attempt("paired", 1);
    expect(attemptAfterRefusal(justPaired, 1_000)).toBe(justPaired);
    expect(due(justPaired, LIST_INTERVAL_MS - 1)).toBe(false);
    expect(signsInAgain(justPaired)).toBe(false);
  });

  it("retries a machine that did not answer soon, and shows the failure after three tries", () => {
    const first = nextPairAttempt(attempt("refused", 4), "failed", 0);
    expect(first.count).toBe(1);
    expect(due(first, PAIR_RETRY_MIN_MS - 1)).toBe(false);
    expect(due(first, PAIR_RETRY_MIN_MS)).toBe(true);
    const second = nextPairAttempt(first, "failed", 0);
    expect(due(second, PAIR_RETRY_MIN_MS)).toBe(false);
    expect(signsInAgain(second)).toBe(true);
    expect(signsInAgain(nextPairAttempt(second, "failed", 0))).toBe(false);
  });
});

describe("applyDeviceList", () => {
  const device = { clientId: "device.access", clientSecret: "made-up" };
  const byHand = { clientId: "by-hand.access", clientSecret: "made-up" };
  const refresh = async (saved: ReadonlyArray<readonly [string, typeof device]>, stale = false) => {
    const tokens = new Map(saved);
    const managed: Array<string> = [];
    await applyDeviceList({
      plan: { keep: [VPS, NAS, PLAIN], remove: [] },
      loadRule: loadZoneRule,
      remove: async () => undefined,
      machinesUrl: "https://kitshn.example.com/device/machines",
      token: device,
      manage: (origin) => void managed.push(origin),
      tokenOf: async (origin) => tokens.get(origin) ?? null,
      saveToken: async (origin, token) => void tokens.set(origin, token),
      isStale: () => stale,
    });
    return { tokens, managed };
  };
  const NAS = "https://t3-nas.extra-zone.test";
  const PLAIN = "http://t3-old.example.com";

  it("changes nothing when its zone rule does not load", async () => {
    const changed: Array<string> = [];
    const note = async (what: string) => void changed.push(what);
    const failing = applyDeviceList({
      plan: { keep: [VPS], remove: [{ origin: MAC, environmentId: EnvironmentId.make(MAC) }] },
      loadRule: () => Promise.reject(new Error("offline")),
      remove: () => note("remove"),
      machinesUrl: "https://kitshn.example.com/device/machines",
      token: device,
      manage: () => void changed.push("manage"),
      tokenOf: async () => null,
      saveToken: () => note("token"),
      isStale: () => false,
    });
    await expect(failing).rejects.toThrow("offline");
    expect(changed).toEqual([]);
  });

  it("gives the token to the machines of the main zone, and leaves the others as they are", async () => {
    const { tokens, managed } = await refresh([
      [VPS, byHand],
      [NAS, byHand],
      [PLAIN, byHand],
    ]);
    expect(tokens.get(VPS)).toEqual(device);
    expect(tokens.get(NAS)).toEqual(byHand);
    expect(tokens.get(PLAIN)).toEqual(byHand);
    // A new one of another zone is left to the person, who has its token.
    expect(managed).toEqual([VPS]);
    expect((await refresh([])).tokens).toEqual(new Map([[VPS, device]]));
  });

  it("writes nothing once a join replaced the token", async () => {
    expect((await refresh([[VPS, byHand]], true)).tokens.get(VPS)).toEqual(byHand);
  });
});
