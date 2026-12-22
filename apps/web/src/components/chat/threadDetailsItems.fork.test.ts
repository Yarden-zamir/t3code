import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

describe("thread details items", () => {
  it.each([
    { items: {}, legacy: false, promptCache: false },
    { items: { context: true }, legacy: false, promptCache: true },
    { items: { context: false }, legacy: true, promptCache: false },
    { items: { context: true, promptCache: false }, legacy: false, promptCache: false },
  ])("shows the prompt cache where the Context window shows, until set: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.promptCache).toBe(row.promptCache);
  });

  it("keeps a prompt cache choice when Context is turned off later", () => {
    // Its default follows Context, so turning Context off later must not undo the choice.
    const promptCache = THREAD_DETAILS_ITEMS.find((item) => item.id === "promptCache")!;
    const contextOn = { threadDetailsItems: { context: true }, threadDetailsUsageEnabled: false };
    expect(setThreadDetailsItem(contextOn, promptCache, true)).toEqual({
      context: true,
      promptCache: true,
    });
  });
});
