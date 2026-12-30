import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { createSaveForAll } from "./saveForAll.ts";

const MAC = EnvironmentId.make("mac");
const PI = EnvironmentId.make("pi");
type Machine = { readonly kitshn: boolean; readonly canShare: boolean; readonly phase?: string };

const appWith = (machines: Readonly<Record<string, Machine>>) => {
  const shown: Array<readonly [string, boolean]> = [];
  const state = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make(
      AsyncResult.success({
        joined: machines[environmentId]!.kitshn,
        settings: { server: {}, client: {} },
      } as never),
    );
  const presentations = Object.entries(machines).map(([id, { canShare, phase = "connected" }]) => [
    EnvironmentId.make(id),
    {
      connection: { phase },
      serverConfig: { environment: { capabilities: { saveForAll: canShare } } },
    },
  ]);
  const forAll = createSaveForAll({
    runtime: Atom.runtime(Layer.empty) as never,
    registry: AtomRegistry.make(),
    presentationsAtom: Atom.make(new Map(presentations as never)) as never,
    machineMapState: state as never,
    updateSettings: null as never,
    canWrite: () => true,
    later: () => undefined,
    show: (key, isShared) => shown.push([key, isShared]),
  });
  return { forAll, shown };
};
const CURRENT = { kitshn: true, canShare: true };
const OLD = { kitshn: true, canShare: false };
const APART = { kitshn: false, canShare: true };

it.each([
  { who: "the first of two", mac: CURRENT, pi: CURRENT, publisher: MAC, tells: false },
  { who: "one on kitshn, not the first", mac: APART, pi: CURRENT, publisher: PI, tells: false },
  {
    who: "nobody: one is old, one not on kitshn",
    mac: OLD,
    pi: APART,
    publisher: null,
    tells: true,
  },
  { who: "nobody, without kitshn", mac: APART, pi: APART, publisher: null, tells: false },
  {
    who: "nobody, and the one on kitshn is offline",
    mac: { ...CURRENT, phase: "disconnected" },
    pi: APART,
    publisher: null,
    tells: false,
  },
])("publishes: $who", ({ mac, pi, publisher, tells }) => {
  const { forAll, shown } = appWith({ mac, pi });
  expect(forAll.publisherOf([MAC, PI])).toBe(publisher);
  // The path of one machine keeps its own key out of the notice.
  forAll.settle(publisher, [MAC, PI], { branchNamePrefix: "all", environmentName: "Mac" });
  expect(shown).toEqual(tells ? [["branchNamePrefix", false]] : []);
});

it("says so when the publisher did not save, but another machine did", () => {
  const { forAll, shown } = appWith({ mac: CURRENT, pi: APART });
  forAll.settle(MAC, [PI], { branchNamePrefix: "all" });
  forAll.settle(MAC, [], { branchNamePrefix: "all" });
  expect(shown).toEqual([["branchNamePrefix", false]]);
});
