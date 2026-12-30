import type { SharedSave } from "@t3tools/contracts/forkSaveForAll";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { choosePublisher, createSharePause } from "./saveForAll.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("shares each value one second after its own last step", () => {
  const sent: Array<readonly [string, SharedSave["values"]["client"], unknown]> = [];
  const pause = createSharePause<string>(
    (publisher, { values, replaces }) => sent.push([publisher, values.client, replaces.client]),
    // oxlint-disable-next-line effecttsgo/global-timers -- as the apps, which run this outside Effect.
    (flush) => setTimeout(flush, 1_000),
  );
  pause.add("mac", { theme: "dark", contrast: 90 }, { contrast: 80, other: 1 });
  vi.advanceTimersByTime(900);
  // An unrelated slider moves on, and holds nothing back.
  pause.add("mac", { opacity: 40 }, {});
  vi.advanceTimersByTime(100);
  expect(sent).toEqual([["mac", { theme: "dark", contrast: 90 }, { contrast: 80 }]]);
  pause.add("mac", { opacity: 45 }, {});
  vi.advanceTimersByTime(999);
  expect(sent).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(sent[1]).toEqual(["mac", { opacity: 45 }, {}]);
  pause.add("mac", { opacity: 50 }, {});
  pause.flush();
  vi.advanceTimersByTime(5_000);
  expect(sent).toHaveLength(3);
});

it.each([
  { who: "the first machine", able: ["mac", "pi"], joined: ["mac", "pi"], publisher: "mac" },
  {
    who: "another one when the first is old",
    able: ["pi"],
    joined: ["mac", "pi"],
    publisher: "pi",
  },
  { who: "rather one on kitshn", able: ["mac", "pi"], joined: ["pi"], publisher: "pi" },
  { who: "nobody", able: [], joined: ["mac"], publisher: null },
])("$who publishes", ({ able, joined, publisher }) => {
  const has = (ids: ReadonlyArray<string>) => (id: string) => ids.includes(id);
  expect(choosePublisher(["mac", "pi"], has(able), has(joined))).toBe(publisher);
});
