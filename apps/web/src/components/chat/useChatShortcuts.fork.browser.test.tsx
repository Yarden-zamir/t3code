import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
import { hasCitableSelection } from "./forkChatCommand";
import { useChatShortcuts } from "./useChatShortcuts";

const shortcutContext = {
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
};

const ctrl = (key: string, command: KeybindingCommand, shiftKey = false) => ({
  command,
  shortcut: { key, metaKey: false, ctrlKey: true, shiftKey, altKey: false, modKey: false },
});

function ChatWithSendKey(props: { submitCommand: ChatComposerHandle["submitCommand"] }) {
  useChatShortcuts({
    enabled: true,
    // No `when`, so the key resolves wherever focus is.
    keybindings: [ctrl("y", "composer.sendBackground")],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        submitCommand: props.submitCommand,
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <>
      <input aria-label="Rename thread" />
      <div contentEditable data-testid="composer-editor" aria-label="Composer" />
    </>
  );
}

// router: false because the chat shortcuts never navigate.
const options = { router: false } as const;

it("sends from a send key only in the composer editor, not in another field", async () => {
  const submitCommand = vi.fn<ChatComposerHandle["submitCommand"]>(() => true);
  await using screen = await render(<ChatWithSendKey submitCommand={submitCommand} />, options);

  await userEvent.click(screen.getByLabelText("Rename thread"));
  await userEvent.keyboard("{Control>}y{/Control}");
  expect(submitCommand).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Composer"));
  await userEvent.keyboard("{Control>}y{/Control}");
  expect(submitCommand).toHaveBeenCalledWith("composer.sendBackground", expect.any(KeyboardEvent));
});

function ChatWithCiteLetter(props: { insertTextAtEnd: ChatComposerHandle["insertTextAtEnd"] }) {
  useChatShortcuts({
    enabled: true,
    keybindings: [
      {
        command: "chat.citeSelection",
        shortcut: {
          key: "q",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          modKey: false,
        },
      },
    ],
    scriptKeybindings: [],
    getShortcutContext: () => shortcutContext,
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: props.insertTextAtEnd,
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <>
      <p>Not a reply</p>
      <div data-assistant-citation-viewport="true">
        <p data-assistant-citation-source="main">Main reply</p>
      </div>
      <aside>
        <div data-assistant-citation-viewport="true">
          <p data-assistant-citation-source="side">Side chat reply</p>
        </div>
      </aside>
      {/* The prompt of a selection that is gone. */}
      <button type="button" data-assistant-cite-action="enabled">
        Cite
      </button>
    </>
  );
}

it("a letter that cites goes to the composer only without a selection to cite", async () => {
  const insertTextAtEnd = vi.fn<ChatComposerHandle["insertTextAtEnd"]>(() => true);
  await using screen = await render(
    <ChatWithCiteLetter insertTextAtEnd={insertTextAtEnd} />,
    options,
  );
  const press = (text: string) => {
    getSelection()!.selectAllChildren(screen.getByText(text).element());
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "q", code: "KeyQ", bubbles: true, cancelable: true }),
    );
  };
  press("Not a reply");
  expect(insertTextAtEnd).toHaveBeenCalledExactlyOnceWith("q");
  insertTextAtEnd.mockClear();
  // Right after the selection, before its prompt shows.
  screen
    .getByRole("button", { name: "Cite" })
    .element()
    .removeAttribute("data-assistant-cite-action");
  press("Main reply");
  press("Side chat reply");
  expect(insertTextAtEnd).not.toHaveBeenCalled();
  // Scrolled out of view, Cite refuses it, so the letter belongs to the composer.
  const chat = screen.getByText("Main reply").element().parentElement!;
  chat.style.cssText = "height: 40px; overflow: auto;";
  chat.append(Object.assign(document.createElement("div"), { style: "height: 400px" }));
  chat.scrollTop = 300;
  press("Main reply");
  expect(insertTextAtEnd).toHaveBeenCalledExactlyOnceWith("q");
});

it("a popped-out thread has its own selection to cite", () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const popout = frame.contentDocument!;
  popout.body.innerHTML =
    '<div data-assistant-citation-viewport="true"><p data-assistant-citation-source="out">Reply</p></div>';
  getSelection()!.removeAllRanges();
  expect(hasCitableSelection(popout)).toBe(false);
  popout.getSelection()!.selectAllChildren(popout.querySelector("p")!);
  expect(hasCitableSelection(popout)).toBe(true);
  expect(hasCitableSelection(document)).toBe(false);
});
