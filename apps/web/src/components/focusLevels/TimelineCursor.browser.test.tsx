import { type LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { createRef, type ComponentProps } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { setFocusLevelsEnabled } from "./focusLevels";
import { CLOSED_THREAD_FIND, useThreadFindStore } from "../chat/threadFindStore";
import { type ThreadPopout, useThreadPopoutStore } from "../../threadPopoutStore";
import { forgetPage, leavePage } from "./reading/enteredPage";
import { useSidebarKeyboard } from "./useSidebarKeyboard";
import { pieceAt } from "./reading/readingCursor";
import { readMessage } from "./reading/readMessage";
import { attachFocusLevelKeys, useFocusLevelShortcuts } from "./useFocusLevelShortcuts";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const COMPOSER_HEIGHT = 120;

function message(id: string, role: "assistant" | "user", text: string, streaming = false) {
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
      streaming,
    },
  } satisfies TimelineProps["timelineEntries"][number];
}

const listRef = createRef<LegendListRef | null>();

/** A chat with a composer that covers the lower part of its timeline, as in the app. */
function Chat({
  entries,
  onCite = () => true,
  quoted = false,
  threadId = "reading-thread",
}: {
  entries: TimelineProps["timelineEntries"];
  /** The draft in the composer has a quote. */
  quoted?: boolean;
  threadId?: string;
  onCite?: NonNullable<TimelineProps["onCiteAssistantText"]>;
}) {
  useFocusLevelShortcuts();
  return (
    <div style={{ position: "relative", height: 500, width: 700 }}>
      <MessagesTimeline
        isWorking={false}
        listRef={listRef}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        routeThreadKey={`environment-local:${threadId}`}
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
        contentInsetEndAdjustment={COMPOSER_HEIGHT}
        emptyPlaceholderInset={0}
        liveFollowEnabled={false}
        onIsAtEndChange={() => {}}
        timelineEntries={entries}
        onCiteAssistantText={onCite}
      />
      <div
        data-chat-composer-stack="true"
        data-chat-composer-surface="true"
        style={{ position: "absolute", insetInline: 0, bottom: 0, height: COMPOSER_HEIGHT }}
      >
        <button type="button">Composer</button>
        {quoted ? <span data-composer-citation-chip="true" /> : null}
      </div>
      <input aria-label="Elsewhere" />
    </div>
  );
}

async function openChat(props: ComponentProps<typeof Chat>) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, keyboardFocusLevels: true });
  onTestFinished(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setFocusLevelsEnabled(false);
  });
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(<Chat {...props} />));
  await vi.waitFor(() => {
    if (!screen.container.querySelector("[data-timeline-scroller]")) throw new Error("No cursor");
  });
  const composer = screen.getByRole("button", { name: "Composer" });
  await act(() => composer.element().focus());
  const press = (keys: string) => userEvent.keyboard(keys);
  const resources = stack.move();
  return {
    screen,
    press,
    update: (next: ComponentProps<typeof Chat>) => screen.rerender(<Chat {...next} />),
    toComposer: () => act(() => composer.element().focus()),
    /** Escape from the composer waits for every other listener first. */
    enter: async () => {
      await press("{Escape}");
      await vi.waitFor(() => expect(selected()).not.toBe(""));
    },
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

const selected = () => (getSelection()?.toString() ?? "").replace(/\s+/g, " ").trim();

/** Where the end that moves is on screen, and where the composer starts. */
function movingEnd() {
  const { focusNode, focusOffset } = getSelection()!;
  const range = document.createRange();
  range.setStart(focusNode!, focusOffset);
  range.collapse(true);
  return {
    end: range.getBoundingClientRect().bottom,
    composer: document.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect().top,
  };
}

it("reads blocks and things out of every kind of markup", () => {
  const row = document.createElement("div");
  row.innerHTML = `
    <h3 class="sr-only">Agent</h3>
    <div data-assistant-citation-source="m">
      <p>See <a href="#a"><span aria-hidden="true"><img alt=""></span>the docs</a> now.</p>
      <ul>
        <li><strong>One</strong> item
          <ul><li><p>Nested</p><p>Second line</p></li></ul>
        </li>
      </ul>
      <div class="chat-markdown-table-container">
        <table><tbody><tr><td>A</td><td><b>B</b></td></tr></tbody></table>
        <button type="button" aria-label="Copy table"></button>
      </div>
      <div class="chat-markdown-codeblock">
        <div class="chat-markdown-codeblock-header select-none">ts <button type="button" aria-label="Copy code"></button></div>
        <pre><code><span>a</span>\n<span>b</span></code></pre>
      </div>
      <p>Area <span data-markdown-math data-markdown-copy="a*b"><span>ab</span></span>.</p>
      <button type="button" aria-expanded="false"><span class="select-none">Details</span></button>
      <div hidden>Closed text</div>
      <p><img role="button" tabindex="0" alt="Plan"></p>
      <iframe title="Page" src="about:blank?t3-fullscreen"></iframe>
    </div>
    <div data-object-menu-actions><button type="button" aria-label="Copy message"></button><p>5:29 PM</p></div>`;
  document.body.append(row);
  onTestFinished(() => row.remove());
  const { text, blocks, things, elements } = readMessage([row]);
  expect(blocks.map(({ kind, start, end }) => [kind, text.slice(start, end)])).toEqual([
    ["text", "See the docs now."],
    ["text", "One item"],
    ["text", "Nested"],
    ["text", "Second line"],
    ["cells", "A\tB"],
    ["lines", "a\nb"],
    ["text", "Area \uFFFC."],
    ["whole", "Details"],
    ["text", "\uFFFC"],
    ["whole", "\uFFFC"],
  ]);
  // A formula is one word, whatever its source is.
  const area = blocks[6]!;
  expect(pieceAt({ text, blocks, things }, "word", area.start + 5)).toEqual({
    start: area.start + 5,
    end: area.start + 6,
  });
  const blockOf = (offset: number) =>
    blocks.findIndex((block) => offset >= block.start && offset <= block.end);
  expect(
    things.map((thing, index) => [
      thing.kind,
      elements[index]!.getAttribute("aria-label") ?? elements[index]!.localName,
      blockOf(thing.start),
    ]),
  ).toEqual([
    ["link", "a", 0],
    ["button", "Copy table", 4],
    ["button", "Copy code", 5],
    ["section", "button", 7],
    ["image", "img", 8],
    ["page", "iframe", 9],
    ["button", "Copy message", 9],
  ]);
});

it("Escape goes from the last block to its message, to the chat, and out", async () => {
  await using chat = await openChat({
    entries: [message("q", "user", "Question"), message("a", "assistant", "First.\n\nLast.")],
  });
  const scroller = document.querySelector("[data-timeline-scroller]");
  await chat.enter();
  expect(selected()).toBe("Last.");
  await chat.press("{Escape}");
  expect(selected()).toBe("First. Last.");
  await chat.press("{Escape}");
  expect(selected()).toBe("");
  expect(scroller).toHaveFocus();
  expect(scroller).not.toHaveAttribute("data-reading-cursor");
  // Back in, and to where the cursor came from.
  await chat.press("{ArrowRight}{ArrowRight}");
  expect(selected()).toBe("Last.");
  // A click takes the cursor along.
  await chat.screen.getByText("First.").click({ position: { x: 1, y: 8 } });
  await chat.press("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
  expect(selected()).toBe("First. Last.");
});

it("keeps the end that moves above the composer, also in a block taller than the view", async () => {
  const code = Array.from({ length: 80 }, (_, line) => `line ${line}`).join("\n");
  await using chat = await openChat({
    entries: [
      message("a", "assistant", `Start\n\n\`\`\`txt\n${code}\n\`\`\`\n\nAfter\n\nEnd`),
      message("b", "assistant", "Next reply"),
    ],
  });
  await expect.element(chat.screen.getByText("line 79")).toBeInTheDocument();
  await chat.enter();
  await chat.press("{Alt>}{ArrowUp}{/Alt}");
  expect(selected()).toBe("Start");
  // Reading goes through the code in pages before it leaves it.
  await chat.press("{ArrowDown}");
  const scroller = document.querySelector("[data-timeline-scroller]")!;
  const top = scroller.scrollTop;
  await chat.press("{ArrowDown}");
  expect(selected()).toContain("line 79");
  await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(top + 100));
  // Extending shows the end at once.
  await chat.press("{Alt>}{ArrowUp}{/Alt}");
  await chat.press("{Alt>}{ArrowDown}{/Alt}{Alt>}{ArrowUp}{/Alt}");
  for (const text of ["line 79", "After", "End", "Next reply"]) {
    await chat.press("{Shift>}{ArrowDown}{/Shift}");
    expect(selected()).toMatch(new RegExp(`^Start.*${text}$`));
    await vi.waitFor(() => {
      const { end, composer } = movingEnd();
      expect(end).toBeLessThan(composer);
      expect(end).toBeGreaterThan(0);
    });
  }
});

it("holds its place while the reply grows, and grows with its own block", async () => {
  const entries = (text: string) => [message("a", "assistant", text, true)];
  await using chat = await openChat({ entries: entries("One two.\n\nThree fo") });
  await chat.enter();
  expect(selected()).toBe("Three fo");
  await chat.screen.rerender(<Chat entries={entries("One two.\n\nThree **four** five.")} />);
  await vi.waitFor(() => expect(selected()).toBe("Three four five."));
  await chat.press("{ArrowUp}{ArrowRight}");
  expect(selected()).toBe("One");
  await chat.screen.rerender(
    <Chat entries={entries("One two.\n\nThree **four** five.\n\n- Six\n- Seven")} />,
  );
  await expect.element(chat.screen.getByText("Seven")).toBeVisible();
  expect(selected()).toBe("One");
  await chat.press("{ArrowRight}");
  expect(selected()).toBe("two");
});

it("cites each reply of a selection, and comes back to it from the composer", async () => {
  const onCite = vi.fn(() => true);
  await using chat = await openChat({
    entries: [
      message("one", "assistant", "First reply"),
      message("q", "user", "Question"),
      message("two", "assistant", "Second reply"),
    ],
    onCite,
    quoted: true,
  });
  await chat.enter();
  await chat.press("{Shift>}{ArrowUp}{ArrowUp}{/Shift}{Enter}");
  expect(onCite.mock.calls).toEqual([
    [expect.objectContaining({ messageId: "one", text: "First reply" }), null],
    [
      expect.objectContaining({ messageId: "two", text: "Second reply" }),
      expect.objectContaining({ viewport: expect.any(HTMLElement) }),
    ],
  ]);
  await act(() => chat.screen.getByRole("button", { name: "Composer" }).element().focus());
  await chat.enter();
  expect(selected()).toMatch(/^First reply.*Question.*Second reply$/);
});

it("comes back to a quote as long as it is in the composer", async () => {
  const threadId = "quoted-thread";
  const entries = [
    message("one", "assistant", "First block\n\nQuoted block\n\nThird block"),
    message("two", "assistant", "Last reply"),
  ];
  await using chat = await openChat({ entries, quoted: true, threadId });
  await chat.enter();
  await chat.press("{ArrowUp}{ArrowUp}");
  expect(selected()).toBe("Quoted block");
  await chat.press("{Enter}");
  for (let count = 0; count < 2; count += 1) {
    await chat.toComposer();
    await chat.enter();
    expect(selected()).toBe("Quoted block");
  }

  // The agent goes on meanwhile.
  await chat.toComposer();
  const more = [...entries, message("three", "assistant", "Newest reply")];
  await chat.update({ entries: more, quoted: true, threadId });
  await chat.enter();
  expect(selected()).toBe("Quoted block");

  // Another thread, and back.
  await chat.toComposer();
  await chat.update({ entries: more, quoted: true, threadId: "other-thread" });
  await chat.enter();
  expect(selected()).toBe("Newest reply");
  await chat.toComposer();
  await chat.update({ entries: more, quoted: true, threadId });
  await chat.enter();
  expect(selected()).toBe("Quoted block");

  // Sent, or taken out.
  await chat.toComposer();
  await chat.update({ entries: more, threadId });
  await chat.enter();
  expect(selected()).toBe("Newest reply");
});

it("comes back to what the mouse cited, and not to another message when that is folded away", async () => {
  const threadId = "mouse-quoted-thread";
  const last = message("two", "assistant", "Last reply");
  const entries = [
    message("one", "assistant", "First block\n\nQuoted block\n\nThird block"),
    message("q", "user", "Question"),
    last,
  ];
  const onCite = vi.fn(() => true);
  await using chat = await openChat({ entries, onCite, quoted: true, threadId });
  const from = chat.screen.getByText("Quoted block").element().firstChild!;
  const to = chat.screen.getByText("Last reply").element().firstChild!;
  // A drag that ends in the next reply cites only the one that it takes most of.
  await userEvent.click(chat.screen.getByText("Quoted block"));
  getSelection()!.setBaseAndExtent(from, 0, to, 1);
  await page.getByRole("button", { name: "Cite selection in composer" }).click();
  expect(onCite).toHaveBeenCalledWith(
    expect.objectContaining({ messageId: "one" }),
    expect.anything(),
  );
  await chat.toComposer();
  await chat.enter();
  expect(selected()).toBe("Quoted block Third block");

  await chat.toComposer();
  await chat.update({ entries: [last], onCite, quoted: true, threadId });
  await chat.enter();
  await vi.waitFor(() => expect(selected()).toBe("Last reply"));
});

it("shows the Cite prompt for a mouse selection until a key takes it over", async () => {
  await using chat = await openChat({ entries: [message("a", "assistant", "Alpha beta. Gamma.")] });
  await chat.screen.getByText("Alpha beta. Gamma.").dblClick({ position: { x: 4, y: 8 } });
  const cite = page.getByRole("button", { name: "Cite selection in composer" });
  await expect.element(cite).toBeVisible();
  await chat.press("{Shift>}{ArrowRight}{/Shift}");
  expect(selected()).toBe("Alpha beta");
  await expect.element(cite).not.toBeInTheDocument();
  await chat.screen.getByText("Alpha beta. Gamma.").dblClick({ position: { x: 4, y: 8 } });
  await expect.element(cite).toBeVisible();
  await chat.press("{Tab}");
  await expect.element(cite).toHaveFocus();
});

it("goes through links with Tab, uses them by digit, and leaves their Enter alone", async () => {
  await using chat = await openChat({
    entries: [
      message(
        "a",
        "assistant",
        "See [one](https://a.example) and [two](https://b.example).\n\nEnd",
      ),
    ],
  });
  const opened: string[] = [];
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    opened.push((event.target as Element).closest("a")!.textContent!);
  };
  document.addEventListener("click", onClick, true);
  onTestFinished(() => document.removeEventListener("click", onClick, true));
  await chat.enter();
  await chat.press("{ArrowUp}{Tab}{Tab}");
  expect(document.activeElement?.textContent).toBe("two");
  await chat.press("{Enter}1");
  expect(opened).toEqual(["two", "one"]);
  await chat.press("{Escape}");
  expect(document.querySelector("[data-timeline-scroller]")).toHaveFocus();
  expect(selected()).toBe("See one and two.");
  await chat.press("{ArrowDown}");
  expect(selected()).toBe("End");
  // Without numbers, a digit is text for the composer.
  await chat.press("1");
  expect(opened).toHaveLength(2);
});

const LINKS = "See [one](https://a.example) and [two](https://b.example).\n\nEnd";

/** What was pressed, by its text. Nothing opens. */
function recordClicks() {
  const clicked: string[] = [];
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    clicked.push((event.target as Element).closest("a, button")?.textContent ?? "");
  };
  document.addEventListener("click", onClick, true);
  onTestFinished(() => document.removeEventListener("click", onClick, true));
  return clicked;
}

const badges = () =>
  [...document.querySelectorAll("[aria-hidden] > .bg-primary")].map((badge) => badge.textContent);
/** Whether the ring is around this element. */
const isRinged = (element: Element) => {
  const ring = document.querySelector("[aria-hidden] > .ring-2")?.getBoundingClientRect();
  const { left, top } = element.getBoundingClientRect();
  return ring !== undefined && Math.hypot(left - ring.left, top - ring.top) < 10;
};

/** From here on, frames run only when the test says so. */
function holdFrames() {
  let held: FrameRequestCallback[] = [];
  const spy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
    held.push(frame);
    return -held.length;
  });
  onTestFinished(() => spy.mockRestore());
  return (count: number) =>
    act(() => {
      for (let left = count; left > 0; left -= 1) {
        const now = held;
        held = [];
        for (const frame of now) frame(0);
      }
    });
}

/** A key as the browser repeats it while it is held. */
function repeatKey(key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

it("keeps a number on its element when others come and go", async () => {
  await using chat = await openChat({ entries: [message("a", "assistant", LINKS)] });
  const clicked = recordClicks();
  const [one, two] = [...document.querySelectorAll<HTMLElement>("a[href]")];
  const late = document.createElement("button");
  late.textContent = "late";
  late.disabled = true;
  one!.before(late);
  await chat.enter();
  await chat.press("{ArrowUp}{Tab}");
  await vi.waitFor(() => expect(badges()).toEqual(["1", "2"]));
  // It comes first in the text, and gets the next number.
  late.disabled = false;
  await vi.waitFor(() => expect(badges()).toEqual(["1", "2", "3"]));
  await chat.press("1");
  expect(clicked).toEqual(["one"]);
  expect(isRinged(one!)).toBe(true);
  await chat.press("3");
  expect(isRinged(late)).toBe(true);
  expect(clicked).toEqual(["one", "late"]);
  // Hidden by a style, which no change of the text tells. The others keep their numbers.
  two!.style.display = "none";
  await vi.waitFor(() => expect(badges()).toEqual(["1", "3"]));
  await chat.press("2");
  late.disabled = true;
  await chat.press("3");
  expect(clicked).toEqual(["one", "late"]);
});

it("leaves digits to a field, and never repeats a press for a held key", async () => {
  await using chat = await openChat({ entries: [message("a", "assistant", LINKS)] });
  const clicked = recordClicks();
  const field = document.createElement("input");
  document.querySelector("a[href]")!.before(field);
  await chat.enter();
  await chat.press("{ArrowUp}{Tab}");
  expect(field).toHaveFocus();
  await chat.press("2");
  expect(field.value).toBe("2");
  await chat.press("{Tab}{Control>}2{/Control}");
  expect(clicked).toEqual([]);
  expect(["2", "Enter", " "].map(repeatKey)).toEqual([true, true, true]);
  expect(clicked).toEqual([]);
  await chat.press("3");
  expect(clicked).toEqual(["two"]);
});

it("leaves the keys of another window alone", async () => {
  await using chat = await openChat({ entries: [message("a", "assistant", LINKS)] });
  const clicked = recordClicks();
  await chat.enter();
  await chat.press("{ArrowUp}{Tab}");
  // The thread pop-outs share this page's code, and each document keeps its own active element.
  const other = document.createElement("iframe");
  document.body.append(other);
  onTestFinished(() => other.remove());
  onTestFinished(attachFocusLevelKeys(other.contentWindow!));
  const before = selected();
  for (const key of ["ArrowDown", "Enter", "Escape", "1", "l"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    other.contentDocument!.body.dispatchEvent(event);
    expect([key, event.defaultPrevented]).toEqual([key, false]);
  }
  expect(selected()).toBe(before);
  expect(clicked).toEqual([]);
});

it("comes back to a long quote whose ends are far apart, unless the user went elsewhere", async () => {
  const text = (index: number) => `Reply ${index}\n\n${"Long text. ".repeat(120)}`;
  await using chat = await openChat({
    entries: Array.from({ length: 100 }, (_, index) =>
      message(`m${index}`, "assistant", text(index)),
    ),
    quoted: true,
  });
  const composer = chat.screen.getByRole("button", { name: "Composer" }).element();
  const row = (id: string) => document.querySelector(`[data-timeline-row-id="${id}-row"]`);
  /** Cites, and scrolls until the list gave the place of these rows to others. */
  const citeAndLose = async (...ids: ReadonlyArray<string>) => {
    await chat.press("{Enter}");
    await act(() => composer.focus());
    let index = 0;
    await vi.waitFor(
      () => {
        void listRef.current!.scrollToIndex({ index: index++ % 60, animated: false });
        expect(ids.filter(row)).toEqual([]);
      },
      { timeout: 5000, interval: 10 },
    );
  };
  await chat.enter();
  await chat.press("{Escape}{Alt>}{ArrowUp}{/Alt}");
  for (let count = 0; count < 33; count += 1) await chat.press("{Shift>}{ArrowUp}{/Shift}");
  const quote = /^Reply 65 .* Reply 98 [^R]*$/;
  await vi.waitFor(() => expect(selected()).toMatch(quote));
  await citeAndLose("m65", "m98");
  await chat.press("{Escape}");
  await vi.waitFor(() => expect(selected()).toMatch(quote), 3000);

  await chat.press("{Alt>}{ArrowUp}{/Alt}");
  await vi.waitFor(() => expect(selected()).toMatch(/^Reply 64 [^R]*$/));
  await citeAndLose("m64");
  const runFrames = holdFrames();
  await chat.press("{Escape}");
  const scroller = document.querySelector("[data-timeline-scroller]");
  await vi.waitFor(() => expect(scroller).toHaveFocus());
  const elsewhere = chat.screen.getByRole("textbox", { name: "Elsewhere" }).element();
  elsewhere.focus();
  await vi.waitFor(async () => {
    await runFrames(1);
    expect(row("m64")).not.toBeNull();
  });
  await runFrames(10);
  expect(elsewhere).toHaveFocus();
  expect(scroller).not.toHaveAttribute("data-reading-cursor");
  expect(selected()).toBe("");
});

it("gives the focus back after a cite only from the composer", async () => {
  await using chat = await openChat({
    entries: [message("a", "assistant", "First.\n\nLast.")],
    onCite: () => {
      composer().focus();
      return true;
    },
  });
  const composer = () =>
    chat.screen.getByRole("button", { name: "Composer" }).element() as HTMLElement;
  const scroller = document.querySelector("[data-timeline-scroller]");
  const elsewhere = chat.screen.getByRole("textbox", { name: "Elsewhere" }).element();
  await chat.enter();
  await chat.press("{Alt>}{Enter}{/Alt}");
  await vi.waitFor(() => expect(scroller).toHaveFocus());
  expect(selected()).toBe("Last.");
  const runFrames = holdFrames();
  await chat.press("{Alt>}{Enter}{/Alt}");
  await vi.waitFor(() => expect(composer()).toHaveFocus());
  elsewhere.focus();
  await runFrames(4);
  expect(elsewhere).toHaveFocus();
});

it("reads a plan that is cut off as one section, and all of it once open", async () => {
  const steps = Array.from({ length: 60 }, (_, index) => `- Step ${index}`).join("\n");
  await using chat = await openChat({
    entries: [
      {
        kind: "proposed-plan",
        id: "plan-row",
        createdAt: CREATED_AT,
        proposedPlan: {
          id: "plan",
          runId: null,
          planMarkdown: `# Plan\n\n${steps}`,
          implementedAt: null,
          implementationThreadId: null,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
        },
      } as unknown as TimelineProps["timelineEntries"][number],
    ],
  });
  await expect.element(chat.screen.getByRole("button", { name: "Expand plan" })).toBeVisible();
  await chat.enter();
  expect(selected()).toMatch(/^Step 0 Step 1 /);
  await chat.press("{Enter}");
  await expect.element(chat.screen.getByRole("button", { name: "Collapse plan" })).toBeVisible();
  await vi.waitFor(() => expect(document.querySelector("[data-timeline-scroller]")).toHaveFocus());
  await chat.press("{Alt>}{ArrowDown}{/Alt}{ArrowDown}{ArrowDown}");
  expect(selected()).toMatch(/^Step \d+$/);
});

it("lets an open find bar have Escape first", async () => {
  await using chat = await openChat({
    entries: [message("a", "assistant", "First.\n\nLast.")],
  });
  await chat.enter();
  const closeFind = vi.fn((event: KeyboardEvent) => {
    if (event.key !== "Escape" || useThreadFindStore.getState().threadKey === null) return;
    event.preventDefault();
    useThreadFindStore.setState(CLOSED_THREAD_FIND);
  });
  window.addEventListener("keydown", closeFind);
  onTestFinished(() => window.removeEventListener("keydown", closeFind));
  onTestFinished(() => useThreadFindStore.setState(CLOSED_THREAD_FIND));
  await act(() => useThreadFindStore.setState({ threadKey: "environment-local:reading-thread" }));
  await chat.press("{Escape}");
  expect(useThreadFindStore.getState().threadKey).toBeNull();
  expect(selected()).toBe("Last.");
  await chat.press("{Escape}");
  expect(selected()).toBe("First. Last.");
});

it("tells a screen reader where the user went, and of a held key only the end", async () => {
  const entries = (text: string) => [message("a", "assistant", text, true)];
  await using chat = await openChat({ entries: entries("One.\n\nTwo.\n\nThree.\n\nFour.\n\nFi") });
  const said: Array<string | null> = [];
  const region = document.querySelector("[aria-live].select-none")!;
  const observer = new MutationObserver(() => said.push(region.textContent));
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  await chat.enter();
  await vi.waitFor(() => expect(said).toEqual(["Fi"]));
  // The selected block grows, and the user did nothing.
  await chat.screen.rerender(
    <Chat entries={entries("One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.")} />,
  );
  await vi.waitFor(() => expect(selected()).toBe("Five."));
  for (let count = 0; count < 4; count += 1) repeatKey("ArrowUp");
  expect(selected()).toBe("One.");
  await vi.waitFor(() => expect(said.at(-1)).toBe("One."));
  expect(said).toEqual(["Fi", "One."]);
});

/** Puts markup into the text of the first reply, before its second paragraph. */
function insert(html: string) {
  const box = document.createElement("div");
  box.innerHTML = html;
  const element = box.firstElementChild as HTMLElement;
  document.querySelectorAll("[data-assistant-citation-source] p")[1]!.before(element);
  return element;
}

it("opens a section and enters a page only on a new press", async () => {
  await using chat = await openChat({
    entries: [message("a", "assistant", "First.\n\nMiddle.\n\nLast.")],
  });
  const clicked = recordClicks();
  insert('<button type="button" aria-expanded="false">Details</button>');
  const frame = insert('<iframe title="Page" src="about:blank?t3-fullscreen"></iframe>');
  onTestFinished(() => forgetPage());
  await chat.enter();
  // First, Details, the page, Middle, Last.
  await chat.press("{ArrowUp}{ArrowUp}{ArrowUp}");
  expect(selected()).toBe("Details");
  repeatKey("ArrowRight");
  expect(isRinged(frame)).toBe(true);
  repeatKey("Tab");
  repeatKey("ArrowRight");
  expect(selected()).toBe("Middle.");
  expect(frame).not.toHaveFocus();
  expect(clicked).toEqual([]);
  await chat.press("{ArrowUp}{ArrowUp}{ArrowRight}");
  expect(clicked).toEqual(["Details"]);
  const scroller = document.querySelector("[data-timeline-scroller]");
  await vi.waitFor(() => expect(scroller).toHaveFocus());
  await chat.press("{ArrowDown}{ArrowRight}");
  expect(frame).toHaveFocus();
  expect(leavePage(frame as HTMLIFrameElement)).toBe(true);
  expect(scroller).toHaveFocus();
});

it("does not enter a page that could not give the focus back, and says why", async () => {
  await using chat = await openChat({
    entries: [message("a", "assistant", "First.\n\nLast.")],
  });
  const frame = insert('<iframe title="Page" src="about:blank"></iframe>');
  await chat.enter();
  await chat.press("{ArrowUp}");
  expect(isRinged(frame)).toBe(true);
  expect(badges()).toEqual([
    "Use the mouse here: this page opened before keyboard focus levels were on.",
  ]);
  const scroller = document.querySelector("[data-timeline-scroller]");
  await chat.press("{Enter}");
  expect(scroller).toHaveFocus();
  await chat.press("{ArrowRight}");
  expect(scroller).toHaveFocus();
  expect(selected()).toBe("Last.");
});

it("runs a thread key of a pop-out on the thread of that pop-out, or not at all", async () => {
  const environmentId = EnvironmentId.make("environment-local");
  const mainRef = { environmentId, threadId: ThreadId.make("main") };
  const threadRef = { environmentId, threadId: ThreadId.make("popped-out") };
  const runThreadAction = vi.fn();
  const openFilterMenu = vi.fn();
  function Sidebar() {
    useSidebarKeyboard({
      routeThreadRef: mainRef,
      searchInputRef: createRef(),
      openFilterMenu,
      runThreadAction,
    });
    return null;
  }
  await using chat = await openChat({ entries: [message("a", "assistant", "Text")] });
  await using _sidebar = await render(<Sidebar />);
  const frame = document.createElement("iframe");
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  const popout = { key: "popout", threadRef, window: frame.contentWindow! } as ThreadPopout;
  useThreadPopoutStore.setState({ popouts: [popout] });
  onTestFinished(() => useThreadPopoutStore.setState({ popouts: [] }));
  onTestFinished(attachFocusLevelKeys(frame.contentWindow!));
  const timeline = frame.contentDocument!.createElement("div");
  timeline.dataset.assistantCitationViewport = "true";
  frame.contentDocument!.body.append(timeline);
  const mod = isMacPlatform(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
  const press = (target: Element, key: string, modifiers: KeyboardEventInit = {}) => {
    const init = { key, ...mod, ...modifiers, bubbles: true, cancelable: true };
    const event = new KeyboardEvent("keydown", init);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const threads = () => runThreadAction.mock.calls.map(([ref, , , preset]) => [ref, preset[0]]);

  expect(press(timeline, "Backspace")).toBe(true);
  expect(press(timeline, "u", { shiftKey: true })).toBe(true);
  expect(threads()).toEqual([
    [threadRef, "archive"],
    [threadRef, "mark-unread"],
  ]);
  // Their menu and field, the sidebar and the settings are in the main window.
  runThreadAction.mockClear();
  const elsewhere = [
    press(timeline, "s", { altKey: true }),
    press(timeline, "r", { altKey: true }),
    press(timeline, "[", { altKey: true }),
    press(timeline, "/"),
  ];
  expect(elsewhere).toEqual([false, false, false, false]);
  expect(threads()).toEqual([]);

  await chat.enter();
  const scroller = document.querySelector("[data-timeline-scroller]")!;
  for (const [key, modifiers] of [
    ["Backspace", {}],
    ["s", { altKey: true }],
    ["r", { altKey: true }],
    ["u", { shiftKey: true }],
  ] as const) {
    expect([key, press(scroller, key, modifiers)]).toEqual([key, true]);
  }
  expect(threads()).toEqual([
    [mainRef, "archive"],
    [mainRef, "snooze"],
    [mainRef, "rename"],
    [mainRef, "mark-unread"],
  ]);
});
