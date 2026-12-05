import {
  ContextHandoffId,
  type OrchestrationV2ContextTransfer,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  forkSummaryOmittedItems,
  resolveSideThreadOpenTarget,
  sideThreadKindOf,
  sideThreadOpenIntentOf,
} from "./sideThread.ts";

const parentThreadId = ThreadId.make("parent");
const lineage = (
  overrides: Partial<{
    parentThreadId: ThreadId | null;
    relationshipToParent: "fork" | "subagent" | null;
    sideChat: boolean;
  }>,
) => ({
  lineage: {
    rootThreadId: parentThreadId,
    parentThreadId,
    relationshipToParent: null,
    forkedFrom: null,
    ...overrides,
  },
});

describe("sideThreadKindOf", () => {
  it.each([
    ["a side chat", lineage({ relationshipToParent: "fork", sideChat: true }), "side-chat"],
    ["an app subagent", { ...lineage({ relationshipToParent: "subagent" }) }, "subagent"],
    [
      "a provider's own subagent",
      { ...lineage({ relationshipToParent: "subagent" }), creationSource: "provider" as const },
      "provider-subagent",
    ],
    ["a fork", lineage({ relationshipToParent: "fork" }), null],
  ])("classifies %s", (_name, thread, kind) => {
    expect(sideThreadKindOf(thread as Parameters<typeof sideThreadKindOf>[0])).toBe(kind);
  });
});

describe("resolveSideThreadOpenTarget", () => {
  it.each([
    // preference, intent, panelAvailable, target
    ["panel", "primary", true, "panel"],
    ["panel", "alternate", true, "main"],
    // The context menu names a place, whatever the preference.
    ["panel", "main", true, "main"],
    // With no panel to open in, every way of asking lands on the main view.
    ["panel", "primary", false, "main"],
  ] as const)(
    "prefers %s, asked %s, panel %s: opens in %s",
    (preference, intent, panelAvailable, target) => {
      expect(resolveSideThreadOpenTarget({ preference, intent, panelAvailable })).toBe(target);
    },
  );
});

describe("sideThreadOpenIntentOf", () => {
  const plain = { metaKey: false, ctrlKey: false, button: 0 };

  it("takes the platform's modifier and the middle button as the other place", () => {
    expect(sideThreadOpenIntentOf(plain, true)).toBe("primary");
    expect(sideThreadOpenIntentOf({ ...plain, metaKey: true }, true)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, ctrlKey: true }, false)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, button: 1 }, false)).toBe("alternate");
    // A key press has no button.
    expect(sideThreadOpenIntentOf({ metaKey: true, ctrlKey: false }, true)).toBe("alternate");
  });
});

describe("forkSummaryOmittedItems", () => {
  const threadId = ThreadId.make("side");
  const handoffId = ContextHandoffId.make("handoff");
  const projection = (
    resolution: OrchestrationV2ContextTransfer["resolution"],
  ): Parameters<typeof forkSummaryOmittedItems>[0] =>
    ({
      thread: { id: threadId },
      contextTransfers: [{ type: "fork", targetThreadId: threadId, resolution }],
      contextHandoffs: [
        { id: handoffId, history: { messages: [], coverage: "", omittedItems: 12 } },
      ],
    }) as never;

  it("counts what a portable summary left out, and nothing for a native copy", () => {
    expect(
      forkSummaryOmittedItems(
        projection({ strategy: "portable_context", contextHandoffId: handoffId }),
      ),
    ).toBe(12);
    expect(
      forkSummaryOmittedItems(
        projection({
          strategy: "native_fork",
          providerThreadRef: { kind: "provider_thread", nativeId: "n", strength: "strong" },
        } as never),
      ),
    ).toBeNull();
    expect(forkSummaryOmittedItems(projection(null))).toBeNull();
  });
});
