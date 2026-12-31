import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { recordServerClock } from "../clock.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { createWakeAwareVisitShell } from "./wakeAwareVisitShell.ts";

const MINUTE = 60_000;
const SERVER_START = Date.UTC(2026, 0, 1);
const WAKE_AT = "2026-01-01T00:04:00.000Z";

/** A thread whose snooze ends in 4 minutes on the server, seen by a phone with its own clock. */
function setup(
  name: string,
  phoneAheadMs: number,
  overrides: Partial<EnvironmentThreadShell> = {},
) {
  const phoneStart = SERVER_START + phoneAheadMs;
  vi.useFakeTimers({ now: phoneStart });
  const environmentId = EnvironmentId.make(name);
  const shellAtom = Atom.make<EnvironmentThreadShell | null>({
    environmentId,
    providerInstanceId: "codex",
    snoozedUntil: WAKE_AT,
    snoozedAt: "2025-12-31T23:00:00.000Z",
    latestRun: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell);
  const generationAtom = Atom.make(0);
  const registry = AtomRegistry.make();
  const visitShellAtom = createWakeAwareVisitShell(
    () => shellAtom,
    () => generationAtom,
  )({ environmentId, threadId: ThreadId.make("snoozed") });
  registry.mount(visitShellAtom);
  return {
    shell: () => registry.get(visitShellAtom),
    connect: () => {
      recordServerClock(environmentId, {
        serverTimeMs: SERVER_START,
        requestedAtMs: phoneStart,
        receivedAtMs: phoneStart,
      });
      registry.set(generationAtom, 1);
    },
    [Symbol.dispose]: () => {
      registry.dispose();
      vi.useRealTimers();
    },
  };
}

it.each([
  ["ahead of", 5 * MINUTE],
  ["behind", -5 * MINUTE],
  ["equal to", 0],
])("reports a wake when it is due on the server, with a phone clock %s it", (name, aheadMs) => {
  using t = setup(`clock-${name}`, aheadMs);
  // Before a session the server's clock is unknown, so a fast phone must not guess.
  expect(t.shell()?.wokeAt).toBeNull();
  t.connect();
  vi.advanceTimersByTime(4 * MINUTE - 1_000);
  expect(t.shell()?.wokeAt).toBeNull();
  vi.advanceTimersByTime(1_100);
  expect(t.shell()?.wokeAt).toBe(WAKE_AT);
});

it("has no shell for a terminal thread, so the chat's tracker never visits one", () => {
  using t = setup("terminal", 0, {
    providerInstanceId: TERMINAL_THREAD_INSTANCE_ID,
  } as Partial<EnvironmentThreadShell>);
  expect(t.shell()).toBeNull();
  t.connect();
  expect(t.shell()).toBeNull();
});
