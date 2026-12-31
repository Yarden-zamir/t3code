import { expect, it, vi } from "vite-plus/test";

import { createEditQueue, type WaitingEdits, withWaitingEdits } from "./settingEditQueue.ts";

type Tab = { readonly name: string; readonly icon?: string };
type Tabs = ReadonlyArray<Tab>;
const tabs = (...names: string[]): Tabs => names.map((name) => ({ name }));
const names = (value: Tabs) => value.map(({ name }) => name).join();
const add = (name: string) => (current: Tabs) => [...current, { name }];
const remove = (name: string) => (current: Tabs) => current.filter((tab) => tab.name !== name);
const rename = (from: string, to: string) => (current: Tabs) =>
  current.map((tab) => (tab.name === from ? { ...tab, name: to } : tab));

/** A server that answers when the test says so, and whose subscription is a separate step. */
function setup(...initial: string[]) {
  let shown = tabs(...initial);
  let waiting: WaitingEdits<Tabs> = { edits: [], base: null };
  const saves: Array<{
    readonly value: Tabs;
    readonly answer: (value: Tabs | null, isConfirmed: boolean) => void;
  }> = [];
  const queue = createEditQueue<Tabs>({
    read: () => shown,
    save: (value) =>
      new Promise((resolve) =>
        saves.push({ value, answer: (next, isConfirmed) => resolve({ value: next, isConfirmed }) }),
      ),
    publish: (next) => (waiting = next),
  });
  return {
    edit: queue.edit,
    saves,
    screen: () => names(withWaitingEdits(shown, waiting)),
    push: (value: Tabs) => {
      shown = value;
      queue.follow();
    },
    /** Answers the save `index` once it was sent. */
    answer: async (index: number, value?: Tabs | null, isConfirmed = true) => {
      await expect.poll(() => saves.length).toBeGreaterThan(index);
      saves[index]!.answer(value === undefined ? saves[index]!.value : value, isConfirmed);
      await Promise.resolve();
    },
  };
}

const swap = (current: Tabs) => current.toReversed();

it("moves back and forth on its own answers, whatever the subscription still brings", async () => {
  const { edit, saves, screen, push, answer } = setup("a", "b");
  for (let n = 0; n < 4; n += 1) edit(swap);
  edit(remove("b"));
  expect(screen()).toBe("a");
  for (let n = 0; n < 4; n += 1) {
    await answer(n);
    push(n % 2 === 0 ? tabs("a", "b") : tabs("b", "a"));
    expect(screen()).toBe("a");
  }
  await answer(4);
  expect(saves.map(({ value }) => names(value))).toEqual(["b,a", "a,b", "b,a", "a,b", "a"]);
  await expect.poll(screen).toBe("a");
  // The subscription counts again once it brings the last answer.
  push(tabs("a"));
  push(tabs("a", "c"));
  expect(screen()).toBe("a,c");
});

it("keeps its last answer until the subscription has it", async () => {
  const { edit, saves, screen, push, answer } = setup("a", "b");
  edit(rename("a", "A"));
  edit(remove("b"));
  await answer(0);
  await answer(1);
  await expect.poll(screen).toBe("A");
  push(tabs("A", "b"));
  expect(screen()).toBe("A");
  edit(add("c"));
  await answer(2);
  expect(names(saves[2]!.value)).toBe("A,c");
});

it("takes the subscription after a while when another device changed the value", async () => {
  vi.useFakeTimers();
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  const { edit, saves, screen, push } = setup("a");
  edit(add("b"));
  saves[0]!.answer(saves[0]!.value, true);
  await vi.advanceTimersByTimeAsync(0);
  push(tabs("x"));
  expect(screen()).toBe("a,b");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(screen()).toBe("x");
});

it("sees its answer in a value whose fields come in another order", async () => {
  const { edit, screen, push, answer } = setup("a");
  edit((current) => current.map((tab) => ({ ...tab, icon: "star" })));
  await answer(0);
  push([{ icon: "star", name: "a" }]);
  push(tabs("later"));
  await expect.poll(screen).toBe("later");
});

it("drops a failed edit and goes on with the others", async () => {
  const { edit, saves, screen, answer } = setup("a");
  edit(rename("a", "A"));
  edit(add("b"));
  await answer(0, null);
  await answer(1);
  expect(names(saves[1]!.value)).toBe("a,b");
  await expect.poll(screen).toBe("a,b");
});

it("drops the edits that wait after a save without an answer, and shows what it read", async () => {
  const { edit, saves, screen, answer } = setup("a", "b");
  edit(remove("a"));
  edit(rename("b", "B"));
  edit(add("c"));
  // The save arrived, and only its answer was lost.
  await answer(0, tabs("b"), false);
  await expect.poll(screen).toBe("b");
  expect(saves).toHaveLength(1);
});
