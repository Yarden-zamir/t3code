import { type LegendListRef } from "@legendapp/list/react";
import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createRef, type ComponentProps } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { setFocusLevelsEnabled } from "./focusLevels";
import { readMessage } from "./reading/readMessage";
import { useFocusLevelShortcuts } from "./useFocusLevelShortcuts";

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
}: {
  entries: TimelineProps["timelineEntries"];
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
        routeThreadKey="environment-local:reading-thread"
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
      </div>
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
      <iframe title="Page"></iframe>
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
    ["text", "Area a*b."],
    ["whole", "Details"],
    ["text", "\uFFFC"],
    ["whole", "\uFFFC"],
  ]);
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
