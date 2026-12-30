import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineMapShareSettingsInput } from "@t3tools/contracts/machineMapClient";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { createSettingsSharer, savedSettingValues, settingsShare } from "./shareSettings.ts";

const A = EnvironmentId.make("a");
const B = EnvironmentId.make("b");
const share = (server: Record<string, unknown>, others: Record<string, unknown> = {}) =>
  settingsShare({
    saved: new Map([
      [A, server],
      [B, others],
    ]),
    preferred: A,
  })!;

/** The apps and servers around the sharer. Each `answer` ends the oldest call. */
function world() {
  const calls: Array<{ id: EnvironmentId; input: MachineMapShareSettingsInput }> = [];
  const notices: Array<{ names: string; tryAgain: () => void; open: boolean }> = [];
  let failing = false;
  const add = createSettingsSharer({
    send: async (id, input) => {
      calls.push({ id, input });
      await Promise.resolve();
      return failing ? null : { shared: true };
    },
    showFailure: (names, tryAgain) => {
      const notice = { names, tryAgain, open: true };
      notices.push(notice);
      return () => {
        notice.open = false;
      };
    },
    pause: () => Promise.resolve(),
  });
  return {
    add,
    calls,
    notices,
    setFailing: (next: boolean) => {
      failing = next;
    },
    /** Every promise here is settled, so one macrotask is after all of them. */
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a macrotask boundary, not a wait for time
    done: () => new Promise((resolve) => setImmediate(resolve)),
    shared: () => calls.flatMap(({ input }) => (input.serverValues ? [input.serverValues] : [])),
  };
}

describe("settingsShare", () => {
  it("takes only saves that worked, and no setting of one machine", () => {
    const saved = { ...DEFAULT_SERVER_SETTINGS, branchNamePrefix: "all" };
    const keys = ["branchNamePrefix", "worktreesDirectory", "setBackgroundNetworkKind"];
    expect(savedSettingValues(saved, keys)).toEqual({ branchNamePrefix: "all" });
    expect(settingsShare({ saved: new Map(), preferred: A })).toBeNull();
    // Every server refused the save, but this app saved its part.
    expect(
      settingsShare({
        saved: new Map(),
        preferred: A,
        client: { font: "mono", browserProfiles: [] },
      }),
    ).toMatchObject({ environmentId: A, server: {}, client: { font: "mono" } });
    expect(settingsShare({ saved: new Map([[B, { x: 1 }]]), preferred: A })?.environmentId).toBe(B);
  });

  it("names the other environments with the same value only", () => {
    expect(share({ x: 1, y: 1 }, { x: 1, y: 2 }).others).toEqual(new Map([[B, { x: 1 }]]));
  });
});

describe("createSettingsSharer", () => {
  it("tells the other environments first, then shares the exact values", async () => {
    const test = world();
    test.add(share({ x: 1 }, { x: 1 }));
    await test.done();
    expect(test.calls).toEqual([
      { id: B, input: { server: [], client: {}, saved: { x: 1 } } },
      { id: A, input: { server: ["x"], serverValues: { x: 1 }, client: {} } },
    ]);
  });

  it("sends saves during a share together, with the last values", async () => {
    const test = world();
    for (let step = 1; step <= 20; step++)
      test.add(share({ slider: step, ["s" + (step % 2)]: step }));
    await test.done();
    expect(test.shared()).toEqual([
      { slider: 1, s1: 1 },
      { slider: 20, s1: 19, s0: 20 },
    ]);
  });

  it("shows one notice for a failed share, and tries again with the saved value", async () => {
    const test = world();
    test.setFailing(true);
    test.add(share({ branchNamePrefix: "all" }));
    await test.done();
    expect(test.notices.map(({ names }) => names)).toEqual(["Branch name prefix"]);
    test.setFailing(false);
    test.notices[0]!.tryAgain();
    await test.done();
    expect(test.shared().at(-1)).toEqual({ branchNamePrefix: "all" });
    expect(test.notices.map(({ open }) => open)).toEqual([false]);
  });

  it("never offers an old value after a newer save", async () => {
    const test = world();
    test.setFailing(true);
    test.add(share({ x: 1, y: 1 }));
    await test.done();
    test.setFailing(false);
    test.add(share({ x: 2 }));
    await test.done();
    expect(test.notices.map(({ names, open }) => [names, open])).toEqual([
      ["X, Y", false],
      ["Y", true],
    ]);
    test.notices[1]!.tryAgain();
    await test.done();
    expect(test.shared()).toEqual([{ x: 1, y: 1 }, { x: 2 }, { y: 1 }]);
  });
});
