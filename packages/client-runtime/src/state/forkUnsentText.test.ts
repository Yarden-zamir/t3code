import { beforeEach, expect, it, vi } from "vite-plus/test";

import { createUnsentText } from "./forkUnsentText.ts";

beforeEach(() => {
  vi.useFakeTimers();
  return () => vi.useRealTimers();
});

it("comes back within a minute, and is deleted then", () => {
  const unsent = createUnsentText();
  unsent.open(false);
  unsent.write("half a thought");
  unsent.close();
  expect(unsent.read()).toBe("");
  vi.advanceTimersByTime(59_000);
  unsent.open(false);
  expect(unsent.read()).toBe("half a thought");
  unsent.close();
  vi.advanceTimersByTime(60_000);
  expect(vi.getTimerCount()).toBe(0);
  unsent.open(false);
  expect(unsent.read()).toBe("");
});

it("never comes back in a share, and survives one", () => {
  const unsent = createUnsentText();
  unsent.open(false);
  unsent.write("mine");
  // A share can replace the open panel without closing it.
  unsent.open(true);
  expect(unsent.read()).toBe("");
  unsent.close();
  unsent.open(false);
  expect(unsent.read()).toBe("mine");
});

it("belongs to one send", () => {
  const unsent = createUnsentText();
  unsent.open(false);
  unsent.write("send me");
  const claimed = unsent.claim();
  unsent.close();
  unsent.open(false);
  expect(unsent.read()).toBe("");
  unsent.write("newer");
  unsent.putBack(claimed);
  expect(unsent.read()).toBe("newer");

  const failed = unsent.claim();
  unsent.putBack(failed);
  expect(unsent.read()).toBe("newer");
});

it("counts the minute from the closing, also when the send fails later", () => {
  const unsent = createUnsentText();
  const sendAndClose = () => {
    unsent.open(false);
    unsent.write("send me");
    const claimed = unsent.claim();
    unsent.close();
    return claimed;
  };
  const failed = sendAndClose();
  vi.advanceTimersByTime(9_000);
  unsent.putBack(failed);
  vi.advanceTimersByTime(50_000);
  unsent.open(false);
  expect(unsent.read()).toBe("send me");

  const late = sendAndClose();
  vi.advanceTimersByTime(9_000);
  unsent.putBack(late);
  vi.advanceTimersByTime(51_000);
  unsent.open(false);
  expect(unsent.read()).toBe("");

  const tooLate = sendAndClose();
  vi.advanceTimersByTime(60_000);
  unsent.putBack(tooLate);
  unsent.open(false);
  expect(unsent.read()).toBe("");
});
