import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  createFirstJoinedMachine,
  type MachineAnswer,
  sharedSettingsToApply,
} from "./sharedClientSettings.ts";

describe("sharedSettingsToApply (MM-416)", () => {
  it("applies every shared value on a device that applied none", () => {
    const plan = sharedSettingsToApply({ mathRenderingEnabled: true, chatWidth: "wide" }, {});
    expect(plan.changed).toEqual({ mathRenderingEnabled: true, chatWidth: "wide" });
  });

  it("keeps a change on the device until the shared value of that key changes", () => {
    const first = sharedSettingsToApply({ mathRenderingEnabled: true, chatWidth: "wide" }, {});
    // The device turned math rendering off; a push with the same shared values changes nothing.
    expect(
      sharedSettingsToApply({ mathRenderingEnabled: true, chatWidth: "wide" }, first.applied),
    ).toEqual({ changed: {}, applied: first.applied });
    // Another key changed: only that key applies, so math rendering stays off.
    const next = sharedSettingsToApply(
      { mathRenderingEnabled: true, chatWidth: "full" },
      first.applied,
    );
    expect(next.changed).toEqual({ chatWidth: "full" });
  });

  it("forgets a key without a shared value, so sharing it again applies it", () => {
    const first = sharedSettingsToApply({ mathRenderingEnabled: true }, {});
    const stopped = sharedSettingsToApply({}, first.applied);
    expect(stopped).toEqual({ changed: {}, applied: {} });
    expect(sharedSettingsToApply({ mathRenderingEnabled: true }, stopped.applied).changed).toEqual({
      mathRenderingEnabled: true,
    });
  });
});

describe("createFirstJoinedMachine", () => {
  /** Machines whose answers the test sets. `open` counts the streams that something reads. */
  function setup(connected: ReadonlyArray<string>) {
    const registry = AtomRegistry.make({
      scheduleTask: (run) => {
        queueMicrotask(run);
        return () => {};
      },
    });
    const connectedAtom = Atom.make(connected).pipe(Atom.keepAlive);
    const open = new Set<string>();
    const answers = Atom.family((_id: string) =>
      Atom.make<MachineAnswer<string>>(null).pipe(Atom.keepAlive),
    );
    const streams = Atom.family((id: string) =>
      Atom.make((get) => {
        open.add(id);
        get.addFinalizer(() => open.delete(id));
        return get(answers(id));
      }).pipe(Atom.setIdleTTL(0)),
    );
    const first = createFirstJoinedMachine({ connectedAtom, answerAtom: streams });
    registry.subscribe(first.valueAtom, () => {}, { immediate: true });
    // The pass goes out in a microtask, and the registry closes an unread atom in the next ones.
    const settle = async () => {
      for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    };
    return {
      open,
      value: () => registry.get(first.valueAtom),
      askAgain: () => first.askAgain(registry),
      connect: async (ids: ReadonlyArray<string>) => {
        registry.set(connectedAtom, ids);
        await settle();
      },
      answer: async (id: string, answer: MachineAnswer<string>) => {
        registry.set(answers(id), answer);
        await settle();
      },
      settle,
    };
  }

  it("listens to one machine at a time, and to none when all are outside kitshn", async () => {
    const { open, value, answer } = setup(["a", "b", "c"]);
    expect([...open]).toEqual(["a"]);
    await answer("a", "notJoined");
    expect([...open]).toEqual(["b"]);
    await answer("b", { joined: "shared" });
    expect([...open]).toEqual(["b"]);
    expect(value()).toBe("shared");
    await answer("b", "notJoined");
    await answer("c", "notJoined");
    expect([...open]).toEqual([]);
    expect(value()).toBe(null);
  });

  it("asks a machine again after it reconnects or on request", async () => {
    const { open, value, answer, connect, askAgain, settle } = setup(["a"]);
    await answer("a", "notJoined");
    await connect([]);
    await answer("a", { joined: "late" });
    await connect(["a"]);
    expect(value()).toBe("late");
    await answer("a", "notJoined");
    expect([...open]).toEqual([]);
    await answer("a", { joined: "later" });
    askAgain();
    await settle();
    expect(value()).toBe("later");
  });
});
