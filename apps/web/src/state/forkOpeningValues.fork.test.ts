import { expect, it } from "vite-plus/test";

import { makeOpeningValues } from "./forkOpeningValues";

it("keeps how far a palette pick was read, also when its visit lands before the thread shows", () => {
  let readUntil = 1;
  let time = 0;
  const openings = makeOpeningValues(
    () => readUntil,
    () => time,
  );
  openings.pick("a");
  readUntil = 2;
  const first = openings.show("a");
  expect(first.value).toBe(1);

  // The visit tracker claims the open again while the thread shows. That is no new pick.
  openings.pick("a");
  first.hide();
  readUntil = 3;
  const second = openings.show("a");
  expect(second.value).toBe(3);
  second.hide();

  // A pick whose thread never showed is too old for this open.
  openings.pick("a");
  readUntil = 4;
  time = 60_000;
  expect(openings.show("a").value).toBe(4);
});
