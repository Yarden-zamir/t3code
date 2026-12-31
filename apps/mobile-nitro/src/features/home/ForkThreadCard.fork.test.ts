import type { MobileThreadCardElement } from "@t3tools/contracts/slotLayout";
import { expect, it, vi } from "vite-plus/test";

/* oxlint-disable t3code/no-mock-soup-in-tests -- the native views do not load in Node; the subject is the tree that the card returns */
vi.mock("nitro-ui-renderer", () => ({ Text: "Text", View: "View" }));
vi.mock("../../ui/Icon.tsx", () => ({ Icon: "Icon" }));
vi.mock("../../ui/Pressable.tsx", () => ({ AccessibilityTitle: "Title" }));
vi.mock("../../ui/RelativeTimeText.tsx", () => ({ RelativeTimeText: "Time" }));
vi.mock("../thread/ThreadHostPressureIcon.tsx", () => ({ ThreadHostPressureIcon: "Pressure" }));
vi.mock("./forkTerminalProgram.ts", () => ({ resolveThreadListRowStatus: () => "failed" }));
vi.mock("./ThreadRowLines.tsx", () => ({
  renderThreadRowToken: ({ id }: { readonly id: string }) => `<${id}>`,
}));
/* oxlint-enable t3code/no-mock-soup-in-tests */

const { ForkThreadCard } = await import("./ForkThreadCard.tsx");

const thread = {
  runtimeMode: "full-access",
  interactionMode: "default",
  hasActionableProposedPlan: false,
  pendingBackgroundTasks: [],
  goal: null,
  lineage: { relationshipToParent: null },
  runtime: { status: "failed", lastError: "Out of disk" },
  visibleItemCount: 0,
  createdAt: "2026-12-31T10:00:00.000Z",
};

function texts(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (typeof node !== "object" || node === null) return [];
  return texts((node as { readonly props?: { readonly children?: unknown } }).props?.children);
}

it.each<[ReadonlyArray<MobileThreadCardElement>, ReadonlyArray<string>]>([
  [["branch"], ["<branch>"]],
  [["error"], ["Out of disk"]],
  [
    ["branch", "error"],
    ["<branch>", "Out of disk"],
  ],
  [["project"], ["<projectName>"]],
])("shows for a failed thread with %j the texts %j", (start, shown) => {
  const card = ForkThreadCard({
    layout: { rows: [{ start, end: ["status"] }] },
    source: { thread, pinned: false, hasQueuedMessages: false, context: {} },
    content: { project: null },
    status: "Failed",
    error: { text: "Out of disk", color: "#f00" },
    theme: {},
    m: (text: unknown) => String(text),
  } as unknown as Parameters<typeof ForkThreadCard>[0]);
  expect(texts(card)).toEqual([...shown, "Failed"]);
});
