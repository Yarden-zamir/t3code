import { RegistryContext } from "@effect/atom-react";
import { type LegendListRef } from "@legendapp/list/react";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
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
  // The drag went back into a panel before the chat.
  const word = getSelection()!.anchorNode!;
  const panel = document.createElement("p");
  panel.textContent = "A panel";
  screen.container.prepend(panel);
  getSelection()!.setBaseAndExtent(word, 8, panel.firstChild!, 3);
  await userEvent.keyboard("{Enter}");
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "Before selected" }),
    expect.objectContaining({ source }),
  );
  expect(getSelection()?.isCollapsed).toBe(true);
  // Back in the chat, the cursor is where the quote was.
  await act(() => scroller.focus());
  expect(getSelection()?.toString()).toBe("Before selected");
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

function message(id: string, role: "assistant" | "user", text: string) {
  return {
    kind: "message",
    id: `${id}-row`,
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  } satisfies TimelineProps["timelineEntries"][number];
}

it("offers to cite the reply part of a selection that leaves the reply", async () => {
  const onCite = vi.fn(() => true);
  await using screen = await render(
    <Timeline
      timelineEntries={[
        message("question", "user", "My question"),
        message("short", "assistant", "Short reply."),
        message("follow-up", "user", "Go on"),
        message("long", "assistant", "A much longer second reply."),
      ]}
      onCiteAssistantText={onCite}
    />,
    { container: paneContainer() },
  );
  const beside = document.createElement("p");
  beside.textContent = "A panel beside the chat";
  screen.container.append(beside);
  const textOf = async (text: string) => {
    const element = screen.getByText(text, { exact: true });
    await expect.element(element).toBeVisible();
    return element.element().firstChild!;
  };
  const question = await textOf("My question");
  const short = await textOf("Short reply.");
  const long = await textOf("A much longer second reply.");
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  // A key press before the selection: the toolbar ignores a selection that nobody made.
  for (const [from, offset, to, end, text] of [
    [long, 7, beside.firstChild!, 7, "longer second reply."],
    [question, 3, short, 5, "Short"],
    [short, 6, long, 27, "A much longer second reply."],
  ] as const) {
    await userEvent.keyboard("{Shift}");
    getSelection()!.setBaseAndExtent(from, offset, to, end);
    await expect.element(cite).toBeVisible();
    await cite.click();
    expect(onCite).toHaveBeenLastCalledWith(expect.objectContaining({ text }), expect.anything());
    await expect.element(cite).not.toBeInTheDocument();
  }
  await userEvent.keyboard("{Shift}");
  getSelection()!.setBaseAndExtent(long, 0, long, 8);
  await expect.element(cite).toBeVisible();
  getSelection()!.setBaseAndExtent(question, 0, question, 4);
  await expect.element(cite).not.toBeInTheDocument();
});

it("keeps the cite prompt at its text while the chat scrolls", async () => {
  const container = paneContainer();
  container.style.height = "400px";
  const lines = Array.from({ length: 60 }, (_, index) => `Line ${index}`).join("\n\n");
  await using screen = await render(
    <Timeline
      timelineEntries={[message("reply", "assistant", lines)]}
      onCiteAssistantText={() => false}
    />,
    { container },
  );
  const line = screen.getByText("Line 55", { exact: true });
  await expect.element(line).toBeVisible();
  const scroller = screen.container.querySelector(".messages-timeline-scroll")!;
  await line.dblClick({ position: { x: 8, y: 8 } });
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  await expect.element(cite).toBeVisible();
  const button = cite.element();
  const distance = () =>
    button.getBoundingClientRect().top - line.element().getBoundingClientRect().top;
  const before = distance();
  for (let step = 0; step < 4; step += 1) {
    const top = line.element().getBoundingClientRect().top;
    scroller.scrollTop -= 15;
    await vi.waitFor(() => {
      expect(line.element().getBoundingClientRect().top).toBeGreaterThan(top);
      expect(distance()).toBeCloseTo(before, 0);
    });
  }
  // The same element: it did not close and open again.
  expect(button.isConnected).toBe(true);
});

it("the cite shortcut quotes the selection of this moment, and none without one", async () => {
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        primaryServerKeybindingsAtom,
        compileResolvedKeybindingsConfig([{ key: "ctrl+shift+y", command: "chat.citeSelection" }]),
      ),
    ],
  });
  onTestFinished(() => registry.dispose());
  const onCite = vi.fn(() => true);
  await using screen = await render(
    <RegistryContext value={registry}>
      <Timeline
        timelineEntries={[message("reply", "assistant", "First second third.")]}
        onCiteAssistantText={onCite}
      />
    </RegistryContext>,
    { container: paneContainer() },
  );
  const text = screen.getByText("First second third.", { exact: true });
  await expect.element(text).toBeVisible();
  const word = text.element().firstChild!;
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  const press = (key: string, options: KeyboardEventInit = {}) =>
    text
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
      );
  const pressCite = () => {
    press("Control", { ctrlKey: true });
    press("Shift", { ctrlKey: true, shiftKey: true });
    press("Y", { code: "KeyY", ctrlKey: true, shiftKey: true });
  };
  // Before the prompt shows at all.
  getSelection()!.setBaseAndExtent(word, 0, word, 5);
  pressCite();
  expect(onCite).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "First" }),
    expect.anything(),
  );
  onCite.mockClear();
  await userEvent.keyboard("{Shift}");
  getSelection()!.setBaseAndExtent(word, 0, word, 5);
  await expect.element(cite).toBeVisible();
  // The selection is gone, and its prompt not yet.
  getSelection()!.collapse(word, 3);
  pressCite();
  expect(onCite).not.toHaveBeenCalled();

  await userEvent.keyboard("{Shift}");
  getSelection()!.setBaseAndExtent(word, 0, word, 5);
  await expect.element(cite).toBeVisible();
  getSelection()!.setBaseAndExtent(word, 0, word, 12);
  pressCite();
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "First second" }),
    expect.anything(),
  );
});

it("a modifier key does not leave the cite prompt at an older selection", async () => {
  const onCite = vi.fn(() => true);
  await using screen = await render(
    <Timeline
      timelineEntries={[message("reply", "assistant", "First second third.")]}
      onCiteAssistantText={onCite}
    />,
    { container: paneContainer() },
  );
  const text = screen.getByText("First second third.", { exact: true });
  await expect.element(text).toBeVisible();
  const word = text.element().firstChild!;
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  await userEvent.keyboard("{Shift}");
  getSelection()!.setBaseAndExtent(word, 0, word, 5);
  await expect.element(cite).toBeVisible();
  using _timers = fakeTimers();
  getSelection()!.setBaseAndExtent(word, 0, word, 12);
  document.dispatchEvent(new Event("selectionchange"));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta", bubbles: true }));
  await act(() => vi.advanceTimersByTime(100));
  await act(() => (cite.element() as HTMLButtonElement).click());
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "First second" }),
    expect.anything(),
  );
});

it("the cite shortcut takes a selection that just became short enough", async () => {
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        primaryServerKeybindingsAtom,
        compileResolvedKeybindingsConfig([{ key: "ctrl+shift+y", command: "chat.citeSelection" }]),
      ),
    ],
  });
  onTestFinished(() => registry.dispose());
  const onCite = vi.fn(() => true);
  const long = "word ".repeat(ASSISTANT_CITATION_MAX_TEXT_LENGTH / 5 + 10).trim();
  await using screen = await render(
    <RegistryContext value={registry}>
      <Timeline
        timelineEntries={[message("reply", "assistant", long)]}
        onCiteAssistantText={onCite}
      />
    </RegistryContext>,
    { container: paneContainer() },
  );
  const text = screen.getByText(/^word word/);
  await expect.element(text).toBeVisible();
  const words = text.element().firstChild!;
  const tooLong = page.getByRole("button", { name: "Selection is too long to cite" });
  // The chat still moves to its end, and a scroll can dismiss the first selection.
  await vi.waitFor(() => {
    if (tooLong.query()) return;
    text.element().dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    getSelection()!.removeAllRanges();
    getSelection()!.setBaseAndExtent(words, 0, words, long.length);
    throw new Error("The prompt does not show yet.");
  });
  // The end of the reply, because the chat stands there.
  getSelection()!.setBaseAndExtent(words, long.length - 4, words, long.length);
  text.element().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Y",
      code: "KeyY",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(onCite).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "word" }),
    expect.anything(),
  );
});
