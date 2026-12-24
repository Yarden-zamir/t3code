import "~/index.css";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import type { ChatComposerHandle } from "./ChatComposer";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { useChatShortcuts } from "./useChatShortcuts";

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentIdentificationMode: () => "none",
  useClientSettings: <T,>(select?: (settings: ClientSettings) => T) =>
    select ? select(DEFAULT_CLIENT_SETTINGS) : false,
}));

vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: () => null,
  useSidebarStageBackdropVariant: () => null,
}));

function setup() {
  return {
    compact: true,
    canOperateThread: true,
    pendingAction: null,
    isRunning: true,
    canInterrupt: true,
    canResume: false,
    isSendBusy: false,
    sendDisabledReason: null,
    isEnvironmentUnavailable: false,
    isPreparingWorktree: false,
    hasSendableContent: false,
    onPreviousPendingQuestion: vi.fn(),
    onInterrupt: vi.fn(),
    onResume: vi.fn(),
    onSubmitMessage: vi.fn(),
    onSubmitCommand: vi.fn<ChatComposerHandle["submitCommand"]>(() => true),
  } satisfies ComponentProps<typeof ComposerPrimaryActions>;
}

it("turns Send into send and go to next unread while its Enter modifiers are held", async () => {
  using _platform = (() => {
    const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    return { [Symbol.dispose]: () => spy.mockRestore() };
  })();
  const props = { ...setup(), isRunning: false, canInterrupt: false, hasSendableContent: true };
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  // Browsers set the flag of every modifier still down, and the store drops one without it.
  const held = new Set<string>();
  const press = (type: "keydown" | "keyup", key: string) =>
    act(() => {
      if (type === "keydown") held.add(key);
      else held.delete(key);
      window.dispatchEvent(
        new KeyboardEvent(type, {
          key,
          bubbles: true,
          metaKey: held.has("Meta"),
          ctrlKey: held.has("Control"),
          altKey: held.has("Alt"),
          shiftKey: held.has("Shift"),
        }),
      );
    });
  const submit = screen.getByRole("button", { name: "Submit message" });

  await press("keydown", "Control");
  await expect.element(submit).toBeVisible();
  await press("keyup", "Control");
  for (const key of ["Meta", "Alt", "Shift"]) await press("keydown", key);
  const nextUnread = screen.getByRole("button", { name: "Send and go to next unread thread" });
  await expect.element(nextUnread).toBeVisible();
  await act(() => (nextUnread.element() as HTMLButtonElement).click());
  expect(props.onSubmitCommand).toHaveBeenCalledWith("composer.sendAndNextUnread");
  expect(props.onSubmitMessage).not.toHaveBeenCalled();
  await act(() => window.dispatchEvent(new Event("blur")));
  await expect.element(submit).toBeVisible();
});

it("sends this composer's draft from the send rows in its send button's tooltip", async () => {
  // The window chat's runner, as when this composer sits in a side chat. A send row must not reach it.
  const submitCommand = vi.fn<ChatComposerHandle["submitCommand"]>(() => true);
  function Chat(props: ComponentProps<typeof ComposerPrimaryActions>) {
    useChatShortcuts({
      enabled: true,
      keybindings: [],
      scriptKeybindings: [],
      getShortcutContext: () => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
        modelPickerOpen: false,
      }),
      threadFindActive: false,
      composerRef: {
        current: { submitCommand } as Partial<ChatComposerHandle> as ChatComposerHandle,
      },
      branchToolbarRef: { current: null },
      closeThreadFind: () => {},
      commands: {},
      fallback: () => undefined,
    });
    return <ComposerPrimaryActions {...props} />;
  }
  const props = { ...setup(), isRunning: false, canInterrupt: false, hasSendableContent: true };
  await using screen = await render(<Chat {...props} />);

  for (const [name, command] of [
    ["Send and start a new thread", "composer.sendAndNewThread"],
    ["Send and go to next unread thread", "composer.sendAndNextUnread"],
  ] as const) {
    await userEvent.hover(screen.getByRole("button", { name: "Submit message" }));
    const action = page.getByRole("button", { name: new RegExp(`^${name}`) });
    await userEvent.hover(action);
    await expect.element(action).toBeVisible();
    await userEvent.click(action);
    expect(props.onSubmitCommand).toHaveBeenLastCalledWith(command);
  }
  expect(props.onSubmitCommand).toHaveBeenCalledTimes(2);
  expect(submitCommand).not.toHaveBeenCalled();
  expect(props.onSubmitMessage).not.toHaveBeenCalled();
});
