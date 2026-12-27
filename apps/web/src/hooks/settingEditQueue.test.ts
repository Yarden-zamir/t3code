import { expect, it } from "vite-plus/test";

import { createEditQueue, type WaitingEdits, withWaitingEdits } from "./settingEditQueue";

type Tabs = ReadonlyArray<string>;
const add = (tab: string) => (tabs: Tabs) => [...tabs, tab];
const rename = (from: string, to: string) => (tabs: Tabs) =>
  tabs.map((tab) => (tab === from ? to : tab));

it("runs each edit on the newest value of the server, and drops one that failed", async () => {
  let server: Tabs = ["a", "b", "c"];
  let waiting: WaitingEdits<Tabs> = { edits: [], saving: null };
  const answers: Array<PromiseWithResolvers<"ok" | "failed">> = [];
  const done = Promise.withResolvers<void>();
  const edit = createEditQueue<Tabs>({
    read: () => server,
    save: async (value) => {
      const answer = Promise.withResolvers<"ok" | "failed">();
      answers.push(answer);
      if ((await answer.promise) === "ok") server = value;
    },
    publish: (next) => {
      waiting = next;
      if (next.edits.length === 0) done.resolve();
    },
  });
  const shown = () => withWaitingEdits(server, waiting);

  edit(rename("a", "A"));
  edit(add("d"));
  edit(rename("b", "B"));
  edit(add("e"));
  expect(shown()).toEqual(["A", "B", "c", "d", "e"]);

  // The update of the server can come before its answer: the first edit does not show twice.
  server = ["A", "b", "c"];
  edit(add("f"));
  expect(shown()).toEqual(["A", "B", "c", "d", "e", "f"]);
  answers[0]!.resolve("ok");
  await expect.poll(() => answers.length).toBe(2);
  answers[1]!.resolve("failed");
  // Another device deletes "b" while the next edit still waits: renaming it must not restore it.
  server = ["A", "c"];
  await expect.poll(() => answers.length).toBe(3);
  answers[2]!.resolve("ok");
  await expect.poll(() => answers.length).toBe(4);
  answers[3]!.resolve("ok");
  await done.promise;
  expect(server).toEqual(["A", "c", "e", "f"]);
});
