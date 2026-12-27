import { expect, it } from "vite-plus/test";

import { createEditQueue, type WaitingEdits, withWaitingEdits } from "./settingEditQueue";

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
  const saves: Array<{ readonly value: Tabs; readonly answer: (value: Tabs | null) => void }> = [];
  const queue = createEditQueue<Tabs>({
    read: () => shown,
    save: (value) => new Promise((answer) => saves.push({ value, answer })),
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
    answer: async (index: number, value?: Tabs | null) => {
      await expect.poll(() => saves.length).toBeGreaterThan(index);
      saves[index]!.answer(value === undefined ? saves[index]!.value : value);
      await Promise.resolve();
    },
  };
}

it("goes on from the answer while the subscription still shows the value before it", async () => {
  const { edit, saves, screen, push, answer } = setup("a", "b", "c");
  edit(remove("b"));
  edit(rename("a", "A"));
  expect(screen()).toBe("A,c");
  await answer(0);
  await answer(1);
  expect(names(saves[1]!.value)).toBe("A,c");
  await expect.poll(screen).toBe("A,c");
  // A late update of the first save, and one that repeats the value before it, are older.
  push(tabs("a", "b", "c"));
  push(tabs("a", "c"));
  expect(screen()).toBe("A,c");
  push(tabs("A", "c"));
  push(tabs("A"));
  expect(screen()).toBe("A");
});

it("shows an edit once when the update comes before the answer", async () => {
  const { edit, screen, push, answer } = setup("a");
  edit(add("b"));
  push(tabs("a", "b"));
  expect(screen()).toBe("a,b");
  await answer(0);
  await expect.poll(screen).toBe("a,b");
});

it("drops a failed edit, and one whose tab another device removed", async () => {
  const { edit, saves, screen, push, answer } = setup("a", "b");
  edit(rename("a", "A"));
  edit(rename("b", "B"));
  push(tabs("a"));
  await answer(0, null);
  await expect.poll(screen).toBe("a");
  expect(saves).toHaveLength(1);
});

it("goes on with the value that it read again after a save without an answer", async () => {
  const { edit, saves, answer } = setup("a", "b");
  edit(remove("a"));
  edit(rename("b", "B"));
  // The save arrived, and only its answer was lost.
  await answer(0, tabs("b"));
  await expect.poll(() => saves.length).toBe(2);
  expect(names(saves[1]!.value)).toBe("B");
});
