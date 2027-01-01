import type { ForkKeybindingCommand } from "@t3tools/contracts/forkKeybindings";
import type { ComponentProps } from "react";
import { create } from "zustand";

import { ShortcutHint, useKeybindingProps } from "./components/focusLevels/ShortcutHint";
import {
  registerFocusLevelCommands,
  runRegisteredFocusLevelCommand,
} from "./components/focusLevels/useFocusLevelShortcuts";
import { dispatchCommandPalette, useCommandPaletteStore } from "./commandPaletteStore";
import { cn } from "./lib/utils";
import { eventDocument } from "./lib/ownerWindow";

/**
 * Fork: the keys of the in-app thread notification. Only the buttons of the newest one name a
 * command, and a key clicks the button that names it, so a key and a click are one path. A key
 * works only while its button can be seen: another message can cover the notification.
 */
type NotificationCommand = Extract<ForkKeybindingCommand, `notification.${string}`>;

interface Newest {
  readonly id: string;
  readonly offersNext: boolean;
}

const useNewest = create<{
  readonly id: string | null;
  readonly offersNext: boolean;
  /** The notification whose buttons can be seen now. */
  readonly seenId: string | null;
}>(() => ({ id: null, offersNext: false, seenId: null }));

/** Moves the keys to the newest notification. Null while none shows. */
export function showKeysOn(newest: Newest | null): void {
  const { id, offersNext } = useNewest.getState();
  if (id === (newest?.id ?? null) && offersNext === (newest?.offersNext ?? false)) return;
  useNewest.setState(newest ?? { id: null, offersNext: false });
}

const NONE: readonly NotificationCommand[] = [];
const OPEN: readonly NotificationCommand[] = ["notification.open"];
const BOTH: readonly NotificationCommand[] = ["notification.open", "notification.makeNext"];

const commandsOf = ({ id, offersNext, seenId }: ReturnType<typeof useNewest.getState>) =>
  id === null || id !== seenId ? NONE : offersNext ? BOTH : OPEN;

/** What the keys can do now. */
export const notificationCommands = () => commandsOf(useNewest.getState());
export const useNotificationCommands = () => useNewest(commandsOf);

/**
 * Reports whether the buttons of a notification can be seen. The toast stack hides the content of
 * the toasts behind the first one until it opens, and tells this only in the page.
 */
function watchSeen(mark: HTMLElement, id: string): () => void {
  const toast = mark.closest('[data-slot="toast-viewport"] > *') ?? mark;
  const report = (isSeen: boolean) => {
    const { seenId } = useNewest.getState();
    if (isSeen ? seenId !== id : seenId === id) useNewest.setState({ seenId: isSeen ? id : null });
  };
  const look = () =>
    report(!toast.hasAttribute("data-limited") && getComputedStyle(mark).pointerEvents !== "none");
  const observer = new MutationObserver(look);
  observer.observe(toast, {
    subtree: true,
    attributeFilter: ["class", "data-expanded", "data-limited"],
  });
  look();
  return () => {
    observer.disconnect();
    report(false);
  };
}

function SeenMark({ notificationId }: { readonly notificationId: string }) {
  return <span hidden ref={(mark) => (mark ? watchSeen(mark, notificationId) : undefined)} />;
}

/** The button of a notification, with its key while the notification is the newest one. */
export function NotificationButton({
  command,
  notificationId,
  className,
  children,
  ...props
}: ComponentProps<"button"> & {
  readonly command: NotificationCommand;
  readonly notificationId: string;
}) {
  const hasKey = useNewest((newest) => newest.id === notificationId);
  const keybindingProps = useKeybindingProps(hasKey ? command : null);
  return (
    <button
      type="button"
      {...props}
      {...keybindingProps}
      // The chip takes the color of its button, because one of them is filled.
      className={cn(className, "gap-0 [&_kbd]:h-4 [&_kbd]:bg-current/15 [&_kbd]:text-inherit")}
    >
      {children}
      {hasKey ? <ShortcutHint command={command} /> : null}
      {hasKey && command === "notification.open" ? (
        <SeenMark notificationId={notificationId} />
      ) : null}
    </button>
  );
}

/** Clicks the button in the window of the key. False when the button cannot be seen there. */
function click(command: NotificationCommand, view: Document): boolean {
  if (!notificationCommands().includes(command)) return false;
  const button = view.querySelector<HTMLElement>(
    `[data-slot="toast-viewport"] [data-keybinding-command="${command}"]`,
  );
  if (button === null) return false;
  // A press of the pointer outside the palette closes it too.
  if (useCommandPaletteStore.getState().open)
    dispatchCommandPalette({ _tag: "SetOpen", open: false });
  button.click();
  return true;
}

let held: NotificationCommand | null = null;
/** A held key is one press: it does not go on to the next notification. */
const press = (command: NotificationCommand) => (event: KeyboardEvent) => {
  if (!event.repeat) held = click(command, eventDocument(event)) ? command : null;
  return held === command;
};

registerFocusLevelCommands({
  "notification.open": press("notification.open"),
  "notification.makeNext": press("notification.makeNext"),
});

// A browser page in the desktop app has the keys of its own process. The app gets these from it
// only while a notification shows (`ReopenClosedViewShortcut`).
globalThis.window?.desktopBridge?.onMenuAction((action) => {
  const command = BOTH.find((candidate) => candidate === action);
  if (command) runRegisteredFocusLevelCommand(command);
});
