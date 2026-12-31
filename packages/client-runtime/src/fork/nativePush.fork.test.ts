import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { NativePushRegisterInput } from "@t3tools/contracts/nativePush";

import { createNativePush, type NativePushDeps, type NativePushIdentity } from "./nativePush.ts";

const mac = EnvironmentId.make("mac");
const box = EnvironmentId.make("box");

function setup(overrides: Partial<NativePushDeps> = {}) {
  let saved: NativePushIdentity | null = null;
  let made = 0;
  const state = {
    connected: [mac],
    token: "token-1",
    servers: new Map<EnvironmentId, NativePushRegisterInput>(),
    registrations: 0,
  };
  const push = createNativePush({
    connectedEnvironmentIds: () => state.connected,
    identity: {
      load: () => saved,
      create: () => (saved = { deviceId: `device-${++made}`, key: `key-${made}` }),
      clear: () => void (saved = null),
    },
    readToken: async () => state.token,
    register: async (id, input) => {
      state.registrations++;
      state.servers.set(id, input);
    },
    unregister: async (id) => void state.servers.delete(id),
    test: async (id) => ({ result: state.servers.has(id) ? "delivered" : "unknown-device" }),
    ...overrides,
  });
  return { push, state };
}

it("contacts no server and makes no key before it is turned on", async () => {
  const { push, state } = setup();
  await push.sync();
  expect(push.enabled()).toBe(false);
  expect(state.registrations).toBe(0);
});

it("registers once per server, and again after a new connection or token", async () => {
  const { push, state } = setup();
  expect(await push.enable()).toBe(1);
  await push.sync();
  expect(state.registrations).toBe(1);

  state.connected = [mac, box];
  await push.sync();
  expect(state.registrations).toBe(2);

  state.token = "token-2";
  await push.sync();
  expect([...state.servers.values()].map(({ token }) => token)).toEqual(["token-2", "token-2"]);

  state.connected = [];
  await push.sync();
  state.connected = [mac];
  await push.sync();
  expect(state.registrations).toBe(5);
});

it("stays off without a token", async () => {
  const { push } = setup({ readToken: () => Promise.reject(new Error("no Firebase")) });
  await expect(push.enable()).rejects.toThrow("no Firebase");
  expect(push.enabled()).toBe(false);
});

it("removes a phone whose registration is still on its way", async () => {
  const release = Promise.withResolvers<void>();
  const servers = new Set<EnvironmentId>();
  const { push } = setup({
    register: async (id) => {
      await release.promise;
      servers.add(id);
    },
    unregister: async (id) => void servers.delete(id),
  });
  const enabling = push.enable();
  const disabling = push.disable();
  release.resolve();
  await Promise.all([enabling, disabling]);
  expect(servers.size).toBe(0);
  expect(push.enabled()).toBe(false);
});

it("forgets the key also when a server refuses the removal, and makes a new one next time", async () => {
  const { push, state } = setup({ unregister: () => Promise.reject(new Error("offline")) });
  await push.enable();
  const before = state.servers.get(mac)?.key;
  await push.disable();
  expect(push.enabled()).toBe(false);
  await push.enable();
  expect(state.servers.get(mac)?.key).not.toBe(before);
});

it("names the servers that sent no test push, and registers with them again", async () => {
  const { push, state } = setup();
  await push.enable();
  expect(await push.test()).toEqual({ type: "delivered", count: 1 });
  state.servers.clear();
  expect(await push.test()).toEqual({ type: "failed", answers: ["unknown-device"] });
  await push.sync();
  expect(await push.test()).toEqual({ type: "delivered", count: 1 });
});
