import "~/index.css";

import type { ClientSettings } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentIdentificationMode: () => "none",
  useClientSettings: <T,>(select?: (settings: ClientSettings) => T) =>
    select ? select(DEFAULT_CLIENT_SETTINGS) : false,
}));
vi.mock("../SidebarStageBackdrop", () => ({
  StageBackdropButtonArt: () => null,
  useSidebarStageBackdropVariant: () => null,
}));

import type { ChatComposerHandle } from "./ChatComposer";
import {
  CollapsedComposerStopAction,
  ComposerPrimaryActions,
  type ComposerStopHandle,
} from "./ComposerPrimaryActions";
import { useChatShortcuts } from "./useChatShortcuts";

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

it.each(["resume", "draft", "question"] as const)(
  "keeps repeat Stop clicks from reaching the action that replaces it (%s)",
  async (mode) => {
    const props = setup();
    const submit = vi.fn();
    const pendingAction =
      mode === "question"
        ? {
            questionIndex: 0,
            isLastQuestion: true,
            canAdvance: true,
            isResponding: false,
            isComplete: true,
          }
        : null;
    const view = (overrides: Partial<ComponentProps<typeof ComposerPrimaryActions>> = {}) => (
      <form
        style={{ display: "flex", justifyContent: "flex-end", width: "400px" }}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <ComposerPrimaryActions {...props} pendingAction={pendingAction} {...overrides} />
      </form>
    );
    await using screen = await render(view());
    using _timers = fakeTimers();
    const stop = screen
      .getByRole("button", { name: "Stop generation" })
      .element() as HTMLButtonElement;
    const { x, y, width, height } = stop.getBoundingClientRect();
    const target = () =>
      document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button");
    await act(() => stop.click());
    await act(() =>
      (
        screen.getByRole("button", { name: "Stopping", exact: true }).element() as HTMLButtonElement
      ).click(),
    );
    expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
    await screen.rerender(
      view({
        isRunning: false,
        canInterrupt: false,
        canResume: true,
        hasSendableContent: mode === "draft",
      }),
    );
    const action = { resume: "Resume thread", draft: "Submit message", question: "Submit" }[mode];
    expect(screen.getByRole("button", { name: "Stop generation" }).query()).toBeNull();
    expect(target()).toBe(screen.getByRole("button", { name: action, exact: true }).element());
    await act(() => {
      for (let i = 0; i < 20; i++) target()?.click();
    });
    await act(() => vi.advanceTimersByTime(499));
    await act(() => target()?.click());
    expect(props.onResume).not.toHaveBeenCalled();
    expect(props.onSubmitMessage).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    await act(() => target()?.click());
    expect(
      { resume: props.onResume, draft: props.onSubmitMessage, question: submit }[mode],
    ).toHaveBeenCalledTimes(1);
    await screen.rerender(view());
    expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
  },
);

it("shows a shortcut stop as Stopping without guarding the action that replaces Stop", async () => {
  const props = setup();
  const stopRef = createRef<ComposerStopHandle>();
  await using screen = await render(<ComposerPrimaryActions {...props} stopRef={stopRef} />);
  await act(() => stopRef.current?.requestStop());
  await act(() => stopRef.current?.requestStop());
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  expect(props.onInterrupt).toHaveBeenCalledTimes(1);
  await screen.rerender(
    <ComposerPrimaryActions
      {...props}
      stopRef={stopRef}
      isRunning={false}
      canInterrupt={false}
      canResume
    />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onResume).toHaveBeenCalledTimes(1);
});

it("allows retry after ten seconds and protects a late stop", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} />);
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await act(() => vi.advanceTimersByTime(9_999));
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(
    <ComposerPrimaryActions {...props} isRunning={false} canInterrupt={false} canResume />,
  );
  await act(() =>
    (screen.getByRole("button", { name: "Resume thread" }).element() as HTMLButtonElement).click(),
  );
  expect(props.onInterrupt).toHaveBeenCalledTimes(2);
  expect(props.onResume).not.toHaveBeenCalled();
});

it("keeps a pending stop when the run id clears and resets it for a different run", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} runId="first" />);
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  await screen.rerender(<ComposerPrimaryActions {...props} runId={null} />);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(<ComposerPrimaryActions {...props} runId="second" />);
  expect(screen.getByRole("button", { name: "Stop generation" }).element()).toBeEnabled();
});

it("swaps the collapsed composer's send button for Stop while a turn can be stopped", async () => {
  const onInterrupt = vi.fn();
  const onSend = vi.fn();
  const collapsed = (overrides: { canInterrupt?: boolean; hasSendableContent?: boolean } = {}) => (
    <CollapsedComposerStopAction
      canOperateThread
      canInterrupt={overrides.canInterrupt ?? true}
      runId="run"
      hasSendableContent={overrides.hasSendableContent ?? false}
      isEditingQueuedMessage={false}
      onInterrupt={onInterrupt}
    >
      <button type="button" onClick={onSend}>
        Send message
      </button>
    </CollapsedComposerStopAction>
  );
  await using screen = await render(collapsed({ hasSendableContent: true }));
  await expect.element(screen.getByRole("button", { name: "Send message" })).toBeVisible();
  await screen.rerender(collapsed());
  using _timers = fakeTimers();
  await act(() =>
    (
      screen.getByRole("button", { name: "Stop generation" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(onInterrupt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Stopping", exact: true }).element()).toBeDisabled();
  await screen.rerender(collapsed({ canInterrupt: false }));
  const send = screen.getByRole("button", { name: "Send message" }).element() as HTMLButtonElement;
  await act(() => send.click());
  await act(() => vi.advanceTimersByTime(499));
  await act(() => send.click());
  expect(onSend).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTime(1));
  await act(() => send.click());
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Send message" }).element()).toBe(send);
});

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

it("previews the action the held modifier selects after paste resets shortcut state", async () => {
  const props = setup();
  await using screen = await render(<ComposerPrimaryActions {...props} hasSendableContent />);
  const send = () => screen.getByRole("button", { name: /(Steer|Queue) message/ }).element();
  const modifier = navigator.platform.toLowerCase().includes("mac") ? "metaKey" : "ctrlKey";
  const key = modifier === "metaKey" ? "Meta" : "Control";

  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, [modifier]: true }));
    window.dispatchEvent(new Event("paste"));
    send().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, [modifier]: true }));
  });
  expect(send()).toHaveAccessibleName("Queue message");

  await act(() => window.dispatchEvent(new KeyboardEvent("keyup", { key })));
  expect(send()).toHaveAccessibleName("Steer message");
});
