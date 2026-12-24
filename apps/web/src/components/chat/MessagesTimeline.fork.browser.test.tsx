import { RegistryContext } from "@effect/atom-react";
import { type LegendListRef } from "@legendapp/list/react";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createRef, type ComponentProps } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { focusLevelContext, setFocusLevelsEnabled } from "../focusLevels/focusLevels";
import { useFocusLevelShortcuts } from "../focusLevels/useFocusLevelShortcuts";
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

function Timeline(
  props: Pick<TimelineProps, "timelineEntries" | "onCiteAssistantText" | "getShortcutContext">,
) {
  return (
    <MessagesTimeline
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
      {...props}
    />
  );
}

// The timeline viewport has size containment, so it needs a pane with a height, as in the app.
function paneContainer() {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  return container;
}

it("keeps the next subagent row's title clear of a card opened at the top edge", async () => {
  const container = paneContainer();
  await using screen = await render(
    <Timeline
      timelineEntries={[subagent("Review implementation", 0), subagent("Check edge cases", 1)]}
    />,
    { container },
  );
  const work = screen.getByRole("button", { name: /Worked for/ });
  await work.click();
  // The shift below moves a row under a pointer left here, and that row's card would open.
  await userEvent.unhover(work);
  // Row 1 moves to y 64, as in the review capture: the card has no room above it.
  container.style.transform = "translateY(10px)";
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

function enableFocusLevels() {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, keyboardFocusLevels: true });
  onTestFinished(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setFocusLevelsEnabled(false);
  });
}

function Reply({ onCite }: { onCite: NonNullable<TimelineProps["onCiteAssistantText"]> }) {
  useFocusLevelShortcuts();
  return (
    <Timeline
      timelineEntries={[
        {
          kind: "message",
          id: "reply-row",
          createdAt: CREATED_AT,
          message: {
            id: MessageId.make("reply"),
            role: "assistant",
            text: "Before **selected** after.",
            runId: null,
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
            streaming: false,
          },
        },
      ]}
      onCiteAssistantText={onCite}
      getShortcutContext={(target) => ({
        ...focusLevelContext(target ?? null),
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
    />
  );
}

function timelineScroller(container: HTMLElement) {
  return vi.waitFor(() => {
    const node = container.querySelector<HTMLElement>("[data-timeline-scroller]");
    if (!node) throw new Error("Timeline scroller not mounted");
    return node;
  });
}

it("cites the mouse selection with Enter while the reply has focus", async () => {
  enableFocusLevels();
  const onCite = vi.fn(() => true);
  await using screen = await render(<Reply onCite={onCite} />, {
    container: paneContainer(),
  });
  const scroller = await timelineScroller(screen.container);
  await screen.getByText("selected", { exact: true }).dblClick();
  await expect
    .element(page.getByRole("button", { name: "Cite selection in composer" }))
    .toBeVisible();
  const source = screen.container.querySelector("[data-assistant-citation-source]");
  expect(source).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(onCite).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "selected" }),
    expect.objectContaining({ source }),
  );
  expect(getSelection()?.isCollapsed).toBe(true);
  scroller.focus();
  expect(Array.from(CSS.highlights.get("timeline-cursor") ?? [], String).join("")).toContain(
    "selected",
  );
});

it("uses a rebound timeline cite shortcut and keeps the selection when the composer declines", async () => {
  enableFocusLevels();
  const keybindings = mergeWithDefaultKeybindings(
    compileResolvedKeybindingsConfig([
      {
        key: "ctrl+enter",
        command: "timeline.citeWithNote",
        when: "timelineFocus && !editableFocus",
      },
    ]),
  );
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(primaryServerKeybindingsAtom, keybindings)],
  });
  onTestFinished(() => registry.dispose());
  const onCite = vi.fn(() => false);
  await using screen = await render(
    <RegistryContext value={registry}>
      <Reply onCite={onCite} />
    </RegistryContext>,
    { container: paneContainer() },
  );
  const scroller = await timelineScroller(screen.container);
  const text = screen.getByText("selected", { exact: true });
  await expect.element(text).toBeVisible();
  scroller.focus();
  getSelection()?.selectAllChildren(text.element());
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  await expect.element(cite).toBeVisible();
  expect(scroller).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(onCite).not.toHaveBeenCalled();
  // Change the live range and press the rebound key before the toolbar refreshes.
  const word = text.element().firstChild!;
  getSelection()?.setBaseAndExtent(word, 0, word, 6);
  scroller.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "select" }),
    expect.objectContaining({ viewport: expect.any(HTMLElement) }),
  );
  expect(getSelection()?.toString()).toBe("select");
  await expect.element(cite).toBeVisible();
});
