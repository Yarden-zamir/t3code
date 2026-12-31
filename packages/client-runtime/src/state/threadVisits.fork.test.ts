import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { makeThreadOpenLedger } from "./threadSearch.ts";
import { createThreadVisitTracker, VISIT_DISPATCH_THROTTLE_MS } from "./threadVisits.ts";

const environmentId = EnvironmentId.make("env-marked-unread");
const START = Date.UTC(2026, 0, 1);
const at = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(START + seconds * 1_000));
/** What the server writes for a mark-unread: 1 ms before the latest result. */
const beforeResult = (seconds: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(START + seconds * 1_000 - 1));

const state = (input: { updatedAt: number; result: number; lastVisitedAt: string }) => ({
  updatedAt: at(input.updatedAt),
  lastVisitedAt: input.lastVisitedAt,
  latestRun: { completedAt: at(input.result) },
  source: { latestRunCompletedAt: DateTime.makeUnsafe(at(input.result)) },
});

/** A thread that this client shows, with a result at +5 s that it has seen. */
async function setup(name: string) {
  vi.useFakeTimers({ now: START });
  const threadId = ThreadId.make(name);
  const shellAtom = Atom.make({
    environmentId,
    id: threadId,
    ...state({ updatedAt: 5, result: 5, lastVisitedAt: at(0) }),
  });
  const generationAtom = Atom.make(1);
  const visits: Array<string> = [];
  let online = true;
  const registry = AtomRegistry.make();
  const tracker = createThreadVisitTracker({
    threadOpens: makeThreadOpenLedger(),
    threadShellAtom: () => shellAtom,
    sessionGenerationAtom: () => generationAtom,
    visit: {
      label: "test-visit",
      run: (_registry, { input }) =>
        Effect.suspend(() => {
          if (!online) return Effect.fail("disconnected");
          visits.push(input.visitedAt);
          return Effect.void;
        }),
    },
  });
  registry.mount(tracker({ environmentId, threadId }));
  await vi.advanceTimersByTimeAsync(0);
  const update = async (next: Parameters<typeof state>[0]) => {
    registry.set(shellAtom, { environmentId, id: threadId, ...state(next) });
    await vi.advanceTimersByTimeAsync(0);
  };
  await update({ updatedAt: 5, result: 5, lastVisitedAt: at(5) });
  expect(visits).toEqual([at(5)]);
  return {
    visits,
    update,
    setOnline: (value: boolean) => {
      online = value;
    },
    reconnect: () => registry.set(generationAtom, registry.get(generationAtom) + 1),
    settle: () => vi.advanceTimersByTimeAsync(3 * VISIT_DISPATCH_THROTTLE_MS),
    [Symbol.dispose]: () => {
      registry.dispose();
      vi.useRealTimers();
    },
  };
}

it("keeps a mark-unread while the visit of a small later update still waits", async () => {
  using t = await setup("waiting");
  await t.update({ updatedAt: 6, result: 5, lastVisitedAt: at(5) });
  await t.update({ updatedAt: 6, result: 5, lastVisitedAt: beforeResult(5) });
  await t.settle();
  expect(t.visits).toEqual([at(5)]);

  await t.update({ updatedAt: 200, result: 200, lastVisitedAt: beforeResult(5) });
  expect(t.visits).toEqual([at(5), at(200)]);
});

it("keeps a mark-unread that follows a failed visit, and still sees the next reply", async () => {
  using t = await setup("failed");
  await t.update({ updatedAt: 6, result: 5, lastVisitedAt: at(5) });
  t.setOnline(false);
  await t.settle();
  await t.update({ updatedAt: 6, result: 5, lastVisitedAt: beforeResult(5) });
  t.setOnline(true);
  t.reconnect();
  await t.settle();
  expect(t.visits).toEqual([at(5)]);

  await t.update({ updatedAt: 900, result: 900, lastVisitedAt: beforeResult(5) });
  expect(t.visits).toEqual([at(5), at(900)]);
});

it("sees a new reply that a reconnect brings together with a mark-unread", async () => {
  using t = await setup("reconnect");
  await t.update({ updatedAt: 6, result: 5, lastVisitedAt: at(5) });
  t.reconnect();
  await t.update({ updatedAt: 20, result: 20, lastVisitedAt: beforeResult(5) });
  expect(t.visits).toEqual([at(5), at(20)]);
});
