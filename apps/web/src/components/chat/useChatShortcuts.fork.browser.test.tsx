import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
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
