import { EnvironmentId } from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;

const CREATED_AT = "2026-03-17T19:12:28.000Z";

function subagent(title: string, index: number) {
  const id = `hover-item-${index}`;
  return {
    kind: "event",
    id: `hover-agent-${index}`,
    createdAt: CREATED_AT,
    projectedItem: {
      position: 0,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: id,
      item: {
        id,
        threadId: "thread-1",
        runId: "run-1",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title,
        startedAt: null,
        completedAt: null,
        updatedAt: {},
        type: "subagent",
        subagentId: `hover-agent-${index}`,
        providerInstanceId: "codex",
        driver: "codex",
        origin: "app_owned",
        childThreadId: `child-${index}`,
        result: `Result for ${title}`,
      },
    },
  } as unknown as TimelineProps["timelineEntries"][number];
}

it("keeps the next subagent row's title clear of a card opened at the top edge", async () => {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(
    <MessagesTimeline
      timelineEntries={[subagent("Review implementation", 0), subagent("Check edge cases", 1)]}
      isWorking={false}
      listRef={createRef<LegendListRef | null>()}
      latestRun={null}
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey="environment-local:thread-row-card-top-edge"
      onOpenThread={() => {}}
      onForkFromRun={async () => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      onAnchorSizeChanged={() => {}}
      contentInsetEndAdjustment={0}
      emptyPlaceholderInset={0}
      liveFollowEnabled
      onIsAtEndChange={() => {}}
    />,
    { container },
  );
  await screen.getByRole("button", { name: /Worked for/ }).click();
  const toggle = screen.getByRole("button", { name: "2 subagents", exact: true });
  await toggle.click();
  // The shift below moves a row under a pointer left here, and that row's card would open.
  await userEvent.unhover(toggle);
  // Row 1 moves to y 64, as in the review capture: the card has no room above it.
  container.style.transform = "translateY(-49px)";
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: "Open Review implementation" });
  const second = screen.getByRole("button", { name: "Open Check edge cases" });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element()).toHaveAttribute("data-popup-open");

  const title = second.getByText("Check edge cases").element().getBoundingClientRect();
  const underTitle = document.elementFromPoint(
    title.left + title.width / 2,
    title.top + title.height / 2,
  );
  expect(second.element().contains(underTitle)).toBe(true);
  await userEvent.hover(second.getByText("Check edge cases"));
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});
