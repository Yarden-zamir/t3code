import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { createWakeAwareVisitShell } from "./wakeAwareVisitShell.ts";

it("tells the tracker of a scheduled wake when it is due, without a server update", () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const snoozedUntil = "2026-01-01T00:01:00.000Z";
  const shell = {
    snoozedUntil,
    snoozedAt: "2025-12-31T23:00:00.000Z",
    latestRun: null,
  } as unknown as EnvironmentThreadShell;
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(shell);
  const registry = AtomRegistry.make();
  const visitShellAtom = createWakeAwareVisitShell(() => shellAtom)({
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("snoozed"),
  });
  const wakes: Array<string | null | undefined> = [];
  const stop = registry.subscribe(visitShellAtom, (next) => wakes.push(next?.wokeAt), {
    immediate: true,
  });
  vi.advanceTimersByTime(59_000);
  expect(wakes).toEqual([null]);
  vi.advanceTimersByTime(1_100);
  expect(wakes).toEqual([null, snoozedUntil]);
  stop();
});
