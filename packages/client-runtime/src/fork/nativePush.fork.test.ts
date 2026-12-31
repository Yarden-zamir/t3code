import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { NativePushRegisterInput } from "@t3tools/contracts/nativePush";

import { createNativePush, type NativePushDeps, type NativePushMachines } from "./nativePush.ts";

const mac = EnvironmentId.make("mac");
const box = EnvironmentId.make("box");

function setup(overrides: Partial<NativePushDeps> = {}) {
  let made = 0;
  const state = {
    phone: null as NativePushMachines | null,
    saved: new Set([mac, box]),
    connected: [mac],
    token: "token-1",
    servers: new Map<EnvironmentId, NativePushRegisterInput>(),
    registrations: 0,
    /** Counts the sessions of each machine. */
    session: new Map<EnvironmentId, number>(),
    /** Each registration waits for its server's gate. */
    gates: new Map<EnvironmentId, Promise<void>>(),
  };
  const push = createNativePush({
    sessions: () => new Map(state.connected.map((id) => [id, state.session.get(id) ?? 1])),
    savedEnvironmentIds: () => state.saved,
    load: () => state.phone,
    save: (machines) => void (state.phone = machines),
    newIdentity: () => ({ deviceId: `device-${++made}`, key: `key-${made}` }),
    readToken: async () => state.token,
    register: async (id, input) => {
      state.registrations++;
      await state.gates.get(id);
      state.servers.set(id, input);
    },
    unregister: async (id, { deviceId }) => {
      if (state.servers.get(id)?.deviceId === deviceId) state.servers.delete(id);
    },
    test: async (id, { deviceId }) => ({
      result: state.servers.get(id)?.deviceId === deviceId ? "delivered" : "unknown-device",
    }),
    leaveTimeout: () => new Promise(() => {}),
    ...overrides,
  });
  return { push, state };
}

/** Runs everything that waits for no gate. The fakes need only microtasks. */
const settle = async () => {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
};

it("contacts no server and makes no key before it is turned on", async () => {
  const { push, state } = setup();
  await push.sync();
  expect(push.enabled()).toBe(false);
  expect(state.phone).toBe(null);
  expect(state.registrations).toBe(0);
});

it("registers once per server, with a key of its own, and again with a new token", async () => {
  const { push, state } = setup();
  expect(await push.enable()).toBe(1);
  await push.sync();
  expect(state.registrations).toBe(1);

  state.connected = [mac, box];
  await push.sync();
  expect(state.registrations).toBe(2);
  expect(state.servers.get(mac)?.key).not.toBe(state.servers.get(box)?.key);

  state.token = "token-2";
  await push.sync();
  expect([...state.servers.values()].map(({ token }) => token)).toEqual(["token-2", "token-2"]);
});

it("stays off without a token", async () => {
  const { push } = setup({ readToken: () => Promise.reject(new Error("no Firebase")) });
  await expect(push.enable()).rejects.toThrow("no Firebase");
  expect(push.enabled()).toBe(false);
});

it("turns off at once while a server does not answer, and a late registration does not stay", async () => {
  const { push, state } = setup();
  const gate = Promise.withResolvers<void>();
  state.gates.set(mac, gate.promise);
  const enabling = push.enable();
  await settle();
  expect(state.registrations).toBe(1);

  push.disable();
  expect(push.enabled()).toBe(false);
  expect(state.phone).toBe(null);

  gate.resolve();
  expect(await enabling).toBe(null);
  await settle();
  expect(state.servers.size).toBe(0);
  expect(state.phone).toBe(null);
});

it("forgets the key of a removed machine, also an offline one, and leaves the others alone", async () => {
  const { push, state } = setup();
  state.connected = [mac, box];
  await push.enable();
  const before = state.phone;

  // Offline or switched off for a while: nothing changes.
  state.connected = [mac];
  await push.sync();
  expect(state.phone).toEqual(before);

  state.saved = new Set([mac]);
  await push.sync();
  expect(state.phone).toEqual({ [mac]: before?.[mac] });
  expect(state.registrations).toBe(2);

  await push.leave(mac, async () => void state.saved.delete(mac));
  expect(state.phone).toEqual({});
  expect(state.servers.has(mac)).toBe(false);
});

it("registers again after a quick reconnect while another server is slow", async () => {
  const { push, state } = setup();
  await push.enable();
  const gate = Promise.withResolvers<void>();
  state.gates.set(box, gate.promise);
  state.connected = [mac, box];
  const slow = push.sync();
  await settle();

  state.servers.delete(mac);
  state.connected = [box];
  push.observe();
  state.connected = [mac, box];
  push.observe();
  const fast = push.sync();
  await settle();
  expect(state.servers.has(mac)).toBe(true);
  gate.resolve();
  await Promise.all([slow, fast]);
});

it("registers again before a test when a server lost the phone", async () => {
  const { push, state } = setup();
  await push.enable();
  state.servers.clear();
  expect(await push.test()).toEqual({ type: "delivered", count: 1 });
});

it("names the servers that sent no test push", async () => {
  const { push } = setup({ test: async () => ({ result: "no-key" }) });
  await push.enable();
  expect(await push.test()).toEqual({ type: "failed", answers: ["no-key"] });
});

it("makes no new key for a machine while its removal runs, and one when the removal fails", async () => {
  const { push, state } = setup();
  await push.enable();
  const gate = Promise.withResolvers<void>();
  const leaving = push.leave(mac, async () => {
    await push.sync(true);
    await gate.promise;
    return "failed";
  });
  await settle();
  expect(state.phone).toEqual({});
  expect(state.servers.size).toBe(0);
  expect(state.registrations).toBe(1);

  gate.resolve();
  expect(await leaving).toBe("failed");
  await settle();
  expect(state.servers.get(mac)?.key).toBe(state.phone?.[mac]?.key);
  expect(state.registrations).toBe(2);
});

it("removes a machine whose server does not answer, after the wait", async () => {
  const timeout = Promise.withResolvers<void>();
  const { push, state } = setup({
    unregister: () => new Promise(() => {}),
    leaveTimeout: () => timeout.promise,
  });
  await push.enable();
  const leaving = push.leave(mac, async () => state.saved.delete(mac));
  await settle();
  expect(state.phone).toEqual({});
  expect(state.saved.has(mac)).toBe(true);
  timeout.resolve();
  expect(await leaving).toBe(true);
});

it("registers again on a new session of a machine that stayed connected", async () => {
  const { push, state } = setup();
  await push.enable();
  state.servers.clear();
  state.session.set(mac, 2);
  await push.sync();
  expect(state.servers.has(mac)).toBe(true);
});

it("turns on again while the server has not answered the removal", async () => {
  const { push, state } = setup({ unregister: () => new Promise(() => {}) });
  await push.enable();
  push.disable();
  expect(await push.enable()).toBe(1);
  expect(state.servers.get(mac)?.key).toBe(state.phone?.[mac]?.key);
});

it("asks a server that refused again only on its own new session or a retry", async () => {
  let asked = 0;
  const { push, state } = setup({
    register: async (id) => {
      if (id !== box) return;
      asked++;
      throw new Error("refused");
    },
  });
  state.connected = [mac, box];
  expect(await push.enable()).toBe(1);
  for (let session = 2; session < 5; session++) {
    state.session.set(mac, session);
    await push.sync();
  }
  expect(asked).toBe(1);
  state.session.set(box, 2);
  await push.sync();
  expect(asked).toBe(2);
  await push.sync(true);
  expect(asked).toBe(3);
});

it("keeps the new registration when the one from before turning off and on arrives late", async () => {
  const first = Promise.withResolvers<void>();
  // Like the server: one device for each token, and the last registration wins.
  const devices = new Map<string, string>();
  let requests = 0;
  const { push, state } = setup({
    register: async (_id, { deviceId, token }) => {
      if (requests++ === 0) await first.promise;
      devices.set(token, deviceId);
    },
    unregister: async (_id, { deviceId }) => {
      for (const [token, device] of devices) if (device === deviceId) devices.delete(token);
    },
  });
  const outdated = push.enable();
  await settle();
  push.disable();
  // The new registration does not wait for the old one.
  expect(await push.enable()).toBe(1);
  expect(devices.get("token-1")).toBe(state.phone?.[mac]?.deviceId);

  first.resolve();
  await outdated;
  await settle();
  expect(devices.get("token-1")).toBe(state.phone?.[mac]?.deviceId);
  expect(requests).toBe(3);
});
