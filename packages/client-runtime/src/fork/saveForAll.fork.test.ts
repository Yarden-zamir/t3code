import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Layer from "effect/Layer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { createSaveForAll } from "./saveForAll.ts";

const MAC = EnvironmentId.make("mac");
const PI = EnvironmentId.make("pi");
/** `kitshn` is null while the app does not know it yet. */
type Machine = {
  readonly kitshn: boolean | null;
  readonly canShare: boolean;
  readonly phase?: string;
};

const appWith = (machines: Readonly<Record<string, Machine>>) => {
  const shown: Array<readonly [string, boolean]> = [];
  const state = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make(
      machines[environmentId]!.kitshn === null
        ? AsyncResult.initial()
        : AsyncResult.success({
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
  const connected = Atom.make(new Map(presentations as never));
  const registry = AtomRegistry.make();
  const steps: Array<() => void> = [];
  const forAll = createSaveForAll({
    runtime: Atom.runtime(Layer.empty) as never,
    registry,
    presentationsAtom: connected as never,
    machineMapState: state as never,
    updateSettings: null as never,
    canWrite: () => true,
    later: (share) => steps.push(share),
    show: (key, isShared) => shown.push([key, isShared]),
  });
  const disconnect = () => registry.set(connected, new Map());
  const endPause = () => steps.splice(0).forEach((share) => share());
  return { forAll, shown, disconnect, endPause };
};
const CURRENT = { kitshn: true, canShare: true };
const OLD = { kitshn: true, canShare: false };
const APART = { kitshn: false, canShare: true };
const UNKNOWN = { kitshn: null, canShare: true };
const KNOWN_MAC = { id: MAC, isKnown: true };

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
  { who: "one known on kitshn first", mac: UNKNOWN, pi: CURRENT, publisher: PI, tells: false },
  {
    who: "one that can and may be on kitshn",
    mac: APART,
    pi: UNKNOWN,
    publisher: PI,
    tells: false,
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
  const chosen = forAll.publisherOf([MAC, PI]);
  expect(chosen?.id ?? null).toBe(publisher);
  // The path of one machine keeps its own key out of the notice.
  forAll.settle(chosen, [MAC, PI], { branchNamePrefix: "all", environmentName: "Mac" });
  expect(shown).toEqual(tells ? [["branchNamePrefix", false]] : []);
});

it("says so when the publisher did not save, but another machine did", () => {
  const { forAll, shown } = appWith({ mac: CURRENT, pi: APART });
  forAll.settle(KNOWN_MAC, [PI], { branchNamePrefix: "all" });
  forAll.settle(KNOWN_MAC, [], { branchNamePrefix: "all" });
  expect(shown).toEqual([["branchNamePrefix", false]]);
});

it("a request that the publisher does not answer is told, also when it is gone by then", async () => {
  const { forAll, shown, disconnect, endPause } = appWith({ mac: CURRENT, pi: APART });
  const publisher = forAll.publisherOf([MAC, PI]);
  forAll.shareLater(publisher, { glassOpacity: 60, voiceMicrophone: "desk" });
  disconnect();
  endPause();
  await vi.waitFor(() => expect(shown).toEqual([["glassOpacity", false]]));
  forAll.settle(publisher, [PI], { branchNamePrefix: "all" });
  expect(shown[1]).toEqual(["branchNamePrefix", false]);
});

it("a new value takes the place of a waiting one, also when nobody can publish it", async () => {
  const { forAll, shown, endPause } = appWith({ mac: APART, pi: APART });
  forAll.shareLater(KNOWN_MAC, { glassOpacity: 60 });
  forAll.shareLater(null, { glassOpacity: 65 });
  forAll.shareLater(KNOWN_MAC, { appearanceContrast: 120 });
  endPause();
  // Each request here fails, and they go out in order.
  await vi.waitFor(() => expect(shown).toEqual([["appearanceContrast", false]]));
});

it("a lost request to a machine that only may be on kitshn is no news without kitshn", async () => {
  const { forAll, shown, endPause } = appWith({ mac: UNKNOWN, pi: APART });
  const publisher = forAll.publisherOf([MAC, PI]);
  forAll.settle(publisher, [PI], { branchNamePrefix: "all" });
  forAll.shareLater(publisher, { glassOpacity: 60 });
  forAll.shareLater(KNOWN_MAC, { appearanceContrast: 120 });
  endPause();
  // Each request here fails, and they go out in order.
  await vi.waitFor(() => expect(shown).toEqual([["appearanceContrast", false]]));
});
