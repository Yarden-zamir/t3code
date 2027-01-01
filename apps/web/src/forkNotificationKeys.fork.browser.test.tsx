import { RegistryContext } from "@effect/atom-react";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { DEFAULT_RESOLVED_KEYBINDINGS, isMacPlatform } from "@t3tools/shared/keybindings";
import * as Atom from "effect/reactivity/Atom";
import { createPortal } from "react-dom";
import { expect, it, onTestFinished } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";

import "./index.css";

import { act, render } from "../test/render";
import { useCommandPaletteStore } from "./commandPaletteStore";
import {
  attachFocusLevelKeys,
  useFocusLevelShortcuts,
} from "./components/focusLevels/useFocusLevelShortcuts";
import { ToastProvider, toastManager } from "./components/ui/toast";
import { NotificationButton, notificationCommands, showKeysOn } from "./forkNotificationKeys";
import { __setClientSettingsForTests } from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "./state/server";

const isMac = isMacPlatform(navigator.platform);
const keybindings = Atom.keepAlive(
  Atom.make<ResolvedKeybindingsConfig>(DEFAULT_RESOLVED_KEYBINDINGS),
);
const setKeybindings = (rules: ResolvedKeybindingsConfig) =>
  act(async () => appAtomRegistry.set(keybindings, rules));
/** The registry of the app, with the keybindings of the test in place of a server's. */
const registry = new Proxy(appAtomRegistry, {
  get: (target, name) => {
    const member: unknown = Reflect.get(target, name);
    return typeof member === "function"
      ? (atom: unknown, ...rest: unknown[]) =>
          member.call(target, atom === primaryServerKeybindingsAtom ? keybindings : atom, ...rest)
      : member;
  },
});

/** Presses a mod+alt key. Returns whether the app took it. */
function press(target: Element, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key,
    altKey: true,
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

async function show(container: Element = document.body) {
  const clicks: string[] = [];
  function App() {
    useFocusLevelShortcuts();
    return (
      <>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal" />
        </div>
        {createPortal(
          <div data-slot="toast-viewport">
            {["newest", "older"].map((id) => (
              <NotificationButton
                key={id}
                command="notification.open"
                notificationId={id}
                onClick={() => clicks.push(id)}
              >
                Open thread
              </NotificationButton>
            ))}
          </div>,
          container,
        )}
      </>
    );
  }
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  onTestFinished(async () => {
    showKeysOn(null);
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await setKeybindings(DEFAULT_RESOLVED_KEYBINDINGS);
  });
  await render(
    <RegistryContext value={registry}>
      <App />
    </RegistryContext>,
  );
  await act(async () => showKeysOn({ id: "newest", offersNext: false }));
  const terminal = document.querySelector("textarea")!;
  terminal.focus();
  const chips = () =>
    [...container.querySelectorAll("button")].map((button) => button.querySelector("kbd") !== null);
  return { clicks, terminal, chips, button: () => container.querySelector("button")! };
}

it("acts once for a held key in a terminal, and then on the next notification", async () => {
  const { clicks, terminal, chips } = await show();
  expect(chips()).toEqual([true, false]);
  expect(press(terminal, "ArrowDown")).toBe(false);
  expect(press(terminal, "ArrowUp")).toBe(true);
  await act(async () => showKeysOn({ id: "older", offersNext: false }));
  expect(chips()).toEqual([false, true]);
  expect(press(terminal, "ArrowUp", { repeat: true })).toBe(true);
  expect(clicks).toEqual(["newest"]);
  expect(press(terminal, "ArrowUp")).toBe(true);
  expect(clicks).toEqual(["newest", "older"]);
  await act(async () => showKeysOn(null));
  expect(press(terminal, "ArrowUp")).toBe(false);
});

it("follows a changed and a removed key, and works while the setting hides the chips", async () => {
  const { clicks, terminal, chips, button } = await show();
  const others = DEFAULT_RESOLVED_KEYBINDINGS.filter(
    (rule) => rule.command !== "notification.open",
  );
  const rule = DEFAULT_RESOLVED_KEYBINDINGS.find((each) => each.command === "notification.open")!;
  const changed = [...others, { ...rule, shortcut: { ...rule.shortcut, key: "k" } }];
  await setKeybindings(changed);
  expect(button().querySelector("kbd")!.textContent).toMatch(/K$/);
  expect(press(terminal, "ArrowUp")).toBe(false);
  // The settings of a test tell no listener, so the new list of keys renders them.
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, tooltipShortcuts: false });
  await setKeybindings([...changed]);
  expect(chips()).toEqual([false, false]);
  expect(button().getAttribute("aria-keyshortcuts")).toMatch(/K$/i);
  expect(press(terminal, "k", { code: "KeyK" })).toBe(true);
  expect(clicks).toEqual(["newest"]);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  await setKeybindings(others);
  expect(chips()).toEqual([false, false]);
  expect(button().hasAttribute("aria-keyshortcuts")).toBe(false);
});

it("acts only in the window that shows the notification", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  onTestFinished(attachFocusLevelKeys(frame.contentWindow!));
  const popout = frame.contentDocument!.body;
  const { clicks, terminal } = await show(popout);
  expect(press(terminal, "ArrowUp")).toBe(false);
  expect(press(popout, "ArrowUp")).toBe(true);
  expect(clicks).toEqual(["newest"]);
});

it("works over the command palette and closes it, as a click does", async () => {
  const { clicks, terminal } = await show();
  await act(async () => useCommandPaletteStore.setState({ open: true }));
  expect(press(terminal, "ArrowUp")).toBe(true);
  expect(clicks).toEqual(["newest"]);
  expect(useCommandPaletteStore.getState().open).toBe(false);
});

it("rests while another message covers the notification, until it goes or the stack opens", async () => {
  function App() {
    useFocusLevelShortcuts();
    return <textarea aria-label="Composer" />;
  }
  await render(
    <ToastProvider>
      <App />
    </ToastProvider>,
  );
  const clicks: string[] = [];
  const ids: string[] = [];
  onTestFinished(async () => {
    await act(async () => ids.forEach((id) => toastManager.close(id)));
    showKeysOn(null);
  });
  const add = (options: Parameters<typeof toastManager.add>[0]) =>
    act(async () => void ids.push(toastManager.add({ timeout: 0, ...options })));
  await add({
    title: "Thread completed",
    data: {
      actionRender: <NotificationButton command="notification.open" notificationId="one" />,
    },
    actionProps: { children: "Open thread", onClick: () => clicks.push("one") },
  });
  await act(async () => showKeysOn({ id: "one", offersNext: false }));
  const composer = document.querySelector("textarea")!;
  composer.focus();
  await expect.poll(notificationCommands).toEqual(["notification.open"]);

  await add({ title: "Message link copied" });
  await expect.poll(notificationCommands).toEqual([]);
  expect(press(composer, "ArrowUp")).toBe(false);
  expect(clicks).toEqual([]);

  await userEvent.hover(page.getByText("Message link copied"));
  await expect.poll(notificationCommands).toEqual(["notification.open"]);
  await userEvent.hover(composer);
  await expect.poll(notificationCommands).toEqual([]);

  await act(async () => toastManager.close(ids[1]!));
  await expect.poll(notificationCommands).toEqual(["notification.open"]);
  expect(press(composer, "ArrowUp")).toBe(true);
  expect(clicks).toEqual(["one"]);
});
