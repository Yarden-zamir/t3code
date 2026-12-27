import { expect, it } from "vite-plus/test";

import { publishUpNext, type UpNextSnapshot, useUpNextStore } from "./upNextStore";

it("asks again on each visit, also when the thread loads after the visit started", () => {
  const show = (routeKey: string, open: string | null) =>
    publishUpNext({ routeKey, open: open === null ? null : { key: open } } as UpNextSnapshot);
  const left = () => [...useUpNextStore.getState().left.keys()];
  show("mac:a", "mac:a");
  useUpNextStore.setState({
    left: new Map([
      ["mac:a", "requests:1"],
      ["mac:b", "requests:2"],
    ]),
  });
  // Left on this visit, so it does not ask again.
  show("mac:a", "mac:a");
  expect(left()).toEqual(["mac:a", "mac:b"]);
  show("mac:c", "mac:c");
  show("mac:a", null);
  expect(left()).toEqual(["mac:a", "mac:b"]);
  show("mac:a", "mac:a");
  expect(left()).toEqual(["mac:b"]);
});
