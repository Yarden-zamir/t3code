import type { LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { type ComponentProps, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { runRegisteredFocusLevelCommand } from "../focusLevels/useFocusLevelShortcuts";
import { useForkScrollToMessage } from "./ForkScrollToMessage";
import { MessagesTimeline } from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";

type Entries = ComponentProps<typeof MessagesTimeline>["timelineEntries"];
const CREATED_AT = "2026-03-17T19:12:28.000Z";

const message = (id: string, role: "user" | "assistant", text: string) =>
  ({
    kind: "message",
    id,
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: null,
      streaming: false,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
  }) as unknown as Entries[number];

const REPLY = Array.from({ length: 40 }, (_, index) => `Line ${index + 1}.`).join("\n\n");
const CHAT = [
  message("old-ask", "user", "First question"),
  message("old-reply", "assistant", REPLY),
  message("ask", "user", "Second question"),
  message("reply", "assistant", `Start of the reply.\n\n${REPLY}`),
];

function Chat(props: {
  /** The app remembers the position of a thread, so each test has its own. */
  readonly threadKey: string;
  readonly entries: Entries;
  readonly bannerHeight?: number;
  readonly historyLoading?: boolean;
}) {
  const listRef = useRef<LegendListRef | null>(null);
  const [ignore] = useState(() => () => {});
  const { threadKey } = props;
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    isServerThread: false,
    detailLoaded: false,
    conversationRows: [],
    workRows: [],
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: props.entries,
    timelineAnchorMessageId: null,
    setTimelineAnchor: ignore,
  });
  const historyControls = {
    hasMoreHistory: false,
    loading: props.historyLoading === true,
    error: null,
    onLoadEarlier: ignore,
  };
  const scrollToMessage = useForkScrollToMessage(
    {
      routeThreadKey: threadKey,
      listRef,
      historyControls,
      onViewportAttach: follow.attachTimelineViewport,
    },
    null,
  );
  return (
    <div data-chat-canvas className="relative flex h-80 w-[640px] flex-col">
      <div className="chat-banner-lane absolute top-0 z-30">
        <div style={{ height: props.bannerHeight ?? 0 }} />
      </div>
      <MessagesTimeline
        isWorking={false}
        listRef={listRef}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        routeThreadKey={threadKey}
        onOpenThread={ignore}
        supportsConversationRollback={false}
        onRevertToTurnCount={ignore}
        isRevertingCheckpoint={false}
        onImageExpand={ignore}
        activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
        markdownCwd={undefined}
        resolvedTheme="light"
        timestampFormat="locale"
        workspaceRoot={undefined}
        anchorMessageId={null}
        onAnchorReady={ignore}
        onAnchorSizeChanged={ignore}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        historyControls={historyControls}
        timelineEntries={props.entries}
        liveFollowEnabled={follow.timelineLiveFollowEnabled}
        onIsAtEndChange={follow.onIsAtEndChangeStable}
        {...scrollToMessage.props}
      />
      {scrollToMessage.pill}
      {follow.showScrollToBottom ? (
        <ScrollToEndButton
          summary={null}
          bottom={4}
          onScrollToEnd={() => follow.scrollToEnd(true)}
        />
      ) : null}
    </div>
  );
}

const scroller = () => document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
/** How far the reply starts below the top of the view. */
const replyTop = () =>
  document.querySelector('[data-timeline-row-id="reply"]')!.getBoundingClientRect().top -
  scroller().getBoundingClientRect().top;
const atEnd = () =>
  scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop < 2 &&
  scroller().scrollTop > 0;

/** Lets a jump that wrongly goes on get to its place. */
async function settle() {
  using _timers = fakeTimers();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
}

function setup() {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, keyboardFocusLevels: true });
}

it("puts the message below the banner, whatever its height", async () => {
  setup();
  await using screen = await render(
    <Chat threadKey="local:banner" entries={CHAT} bannerHeight={120} />,
  );
  await screen.getByRole("button", { name: "Scroll to message" }).click();
  await vi.waitFor(() => {
    expect(replyTop()).toBeGreaterThan(120);
    expect(replyTop()).toBeLessThan(200);
  });
});

it("Scroll to end by click leaves the message of the jump, as its key does", async () => {
  setup();
  await using screen = await render(<Chat threadKey="local:end" entries={CHAT} />);
  await vi.waitFor(() => expect(document.querySelector("[data-timeline-scroller]")).not.toBeNull());
  const selected = () => document.getSelection()!.toString();
  const byClick = () => screen.getByRole("button", { name: "Scroll to end" }).click();
  const byKey = () => act(() => void runRegisteredFocusLevelCommand("timeline.jumpToLatest"));
  for (const toEnd of [byClick, byKey]) {
    await act(() => scroller().focus({ preventScroll: true }));
    await screen.getByRole("button", { name: "Scroll to message" }).click();
    await vi.waitFor(() => expect(selected()).toContain("Start of the reply."));
    await toEnd();
    await vi.waitFor(() => expect(atEnd()).toBe(true));
    expect(selected()).toBe("");
  }
});

it("a jump that waits for older messages ends when something newer moves the view", async () => {
  setup();
  await using screen = await render(<Chat threadKey="local:waits" entries={CHAT} historyLoading />);
  const jump = screen.getByRole("button", { name: "Scroll to message" });
  const end = screen.getByRole("button", { name: "Scroll to end" });
  await expect.element(jump).toBeVisible();
  await userEvent.wheel(scroller(), { delta: { y: -300 } });
  await expect.element(end).toBeVisible();
  await jump.click();
  await end.click();
  await vi.waitFor(() => expect(atEnd()).toBe(true));
  await screen.rerender(<Chat threadKey="local:waits" entries={CHAT} />);
  await settle();
  expect(atEnd()).toBe(true);

  await screen.rerender(<Chat threadKey="local:waits" entries={CHAT} historyLoading />);
  await jump.click();
  await userEvent.wheel(scroller(), { delta: { y: -100 } });
  await screen.rerender(<Chat threadKey="local:waits" entries={CHAT} />);
  await settle();
  expect(replyTop()).toBeLessThan(-100);

  // Without anything newer, it goes on.
  await screen.rerender(<Chat threadKey="local:waits" entries={CHAT} historyLoading />);
  await jump.click();
  await screen.rerender(<Chat threadKey="local:waits" entries={CHAT} />);
  await vi.waitFor(() => expect(Math.abs(replyTop() - 40)).toBeLessThan(5));
});
