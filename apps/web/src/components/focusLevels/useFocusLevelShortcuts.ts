import {
  FORK_KEYBINDING_COMMANDS,
  type ForkKeybindingCommand,
} from "@t3tools/contracts/forkKeybindings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { useLayoutEffect } from "react";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { eventDocument, isElementOfAnyWindow } from "../../lib/ownerWindow";
import { isPreviewFocused } from "../../lib/previewFocus";
import { isTerminalFocused, isTerminalThreadAppChord } from "../../lib/terminalFocus";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  type FocusLevel,
  focusLevel,
  focusLevelContext,
  focusLevelOf,
  focusLevelSideways,
  focusLevelUp,
  focusLevelsEnabled,
  setFocusLevelsEnabled,
  watchFocusLevelChanges,
} from "./focusLevels";
import { registerCommandRunner } from "../../shortcuts/commandRunner";

/** Runs a command for the focused element. False lets the key event through untouched. */
export type FocusLevelCommandHandler = (event: KeyboardEvent) => boolean;

const handlers = new Map<ForkKeybindingCommand, Set<FocusLevelCommandHandler>>();

/**
 * Components that own the state of a command register a handler while they are mounted, such as
 * the sidebar for thread actions and the timeline cursor for its keys.
 */
export function registerFocusLevelCommands(
  entries: Partial<Record<ForkKeybindingCommand, FocusLevelCommandHandler>>,
): () => void {
  const added: Array<[ForkKeybindingCommand, FocusLevelCommandHandler]> = [];
  for (const command of FORK_KEYBINDING_COMMANDS) {
    const handler = entries[command];
    if (!handler) continue;
    const set = handlers.get(command) ?? new Set();
    set.add(handler);
    handlers.set(command, set);
    added.push([command, handler]);
  }
  return () => {
    for (const [command, handler] of added) handlers.get(command)?.delete(handler);
  };
}

/** Whether a mounted component handles `command` now, such as the Settings find box. */
export function hasRegisteredFocusLevelCommand(command: ForkKeybindingCommand): boolean {
  return (handlers.get(command)?.size ?? 0) > 0;
}

/**
 * Runs a registered command from outside the keyboard, such as the command palette. Thread
 * actions then act on the open thread, because no sidebar row has focus.
 */
export function runRegisteredFocusLevelCommand(command: ForkKeybindingCommand): boolean {
  const event = new KeyboardEvent("keydown");
  return Array.from(handlers.get(command) ?? []).some((handler) => handler(event));
}

const FORK_COMMANDS: ReadonlySet<string> = new Set(FORK_KEYBINDING_COMMANDS);

function isForkCommand(command: string): command is ForkKeybindingCommand {
  return FORK_COMMANDS.has(command);
}

/** The commands that `keyboardFocusLevels` turns on. */
function isLevelCommand(command: ForkKeybindingCommand): boolean {
  return (
    command.startsWith("focus.") ||
    command.startsWith("sidebar.") ||
    command.startsWith("timeline.")
  );
}

/**
 * What a thread pop-out does itself. The sidebar, the menus and the rename field are in the main
 * window, so a key for one of those would act where the user does not look.
 */
function worksInPopout(command: ForkKeybindingCommand): boolean {
  return (
    command.startsWith("focus.") ||
    command.startsWith("timeline.") ||
    command.startsWith("notification.") ||
    command === "thread.archive" ||
    command === "thread.markUnread"
  );
}

const DIRECT_FOCUS: Partial<Record<ForkKeybindingCommand, FocusLevel>> = {
  "focus.composer": "composer",
  "focus.timeline": "timeline",
  "focus.sidebar": "sidebar",
  "focus.rightPanel": "rightPanel",
};

function stepRightPanelTab(direction: 1 | -1): boolean {
  const tabs = Array.from(
    document.querySelectorAll<HTMLElement>("[data-right-panel-tab-activate]"),
  );
  if (tabs.length < 2) return false;
  const active = tabs.findIndex((tab) => tab.closest('[data-active-tab="true"]') !== null);
  const next = tabs[(active + direction + tabs.length) % tabs.length];
  if (!next) return false;
  next.click();
  return true;
}

/** What the keyboard cursor of a timeline wants before anything else gets the key. */
interface TimelineKeys {
  /** Escape goes one size wider, also while the prompt of a mouse selection shows. */
  readonly takesEscape: (event: KeyboardEvent) => boolean;
  /** Uses the thing with the number of this key, or holds back a repeated press. */
  readonly takesKey: (event: KeyboardEvent) => boolean;
}

const timelineKeys = new Set<TimelineKeys>();
const attachedWindows = new Map<Window, { count: number; readonly detach: () => void }>();

const app: {
  keybindings: ResolvedKeybindingsConfig;
  navigate: ReturnType<typeof useNavigate> | null;
  settingsPageOpen: boolean;
} = { keybindings: [], navigate: null, settingsPageOpen: false };

function runBuiltIn(command: ForkKeybindingCommand, event: KeyboardEvent): boolean {
  const doc = eventDocument(event);
  const level = focusLevelOf(event.target);
  const direct = DIRECT_FOCUS[command];
  if (direct) return focusLevel(direct, doc);
  switch (command) {
    case "focus.up":
      return level !== null && focusLevelUp(level, doc);
    case "focus.left":
      return level !== null && focusLevelSideways(level, "left", doc);
    case "focus.right":
      return level !== null && focusLevelSideways(level, "right", doc);
    case "rightPanel.previousTab":
      return stepRightPanelTab(-1);
    case "rightPanel.nextTab":
      return stepRightPanelTab(1);
    case "settings.open":
      void app.navigate?.({ to: "/settings" });
      return true;
    default:
      return false;
  }
}

function resolve(event: KeyboardEvent): ForkKeybindingCommand | null {
  if (event.isComposing) return null;
  // A shortcut recorder in Settings > Keybindings gets every key, also a bound one.
  if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]"))
    return null;
  const command = resolveShortcutCommand(event, app.keybindings, {
    context: {
      settingsPageOpen: app.settingsPageOpen,
      terminalFocus: isTerminalFocused(event),
      previewFocus: isPreviewFocused(),
      editableFocus: !isTerminalThreadAppChord(event) && isEditableFocused(event.target),
      isWeb: !isElectron,
      isDesktop: isElectron,
      ...focusLevelContext(event.target),
    },
  });
  if (command === null || !isForkCommand(command)) return null;
  // A notification shows above the palette, with its keys.
  if (isCommandPaletteOpen() && !command.startsWith("notification.")) return null;
  if (isLevelCommand(command) && !focusLevelsEnabled()) return null;
  if (eventDocument(event) !== document && !worksInPopout(command)) return null;
  return command;
}

function run(command: ForkKeybindingCommand, event: KeyboardEvent): boolean {
  return (
    Array.from(handlers.get(command) ?? []).some((handler) => handler(event)) ||
    runBuiltIn(command, event)
  );
}

function onCapture(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  const isText = event.isComposing || event.keyCode === 229 || isCommandPaletteOpen();
  if (!isText && [...timelineKeys].some((keys) => keys.takesKey(event))) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const command = resolve(event);
  if (command === null) return;
  if (command === "focus.up" && ![...timelineKeys].some((keys) => keys.takesEscape(event))) return;
  if (!run(command, event)) return;
  event.preventDefault();
  event.stopPropagation();
}

// Reached only when no element stopped the event. ProseMirror marks every Escape in the
// composer as handled, so there a mark from before this point does not count as a use.
function onDocumentEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || resolve(event) !== "focus.up") return;
  const markedByElement = event.defaultPrevented;
  if (markedByElement && focusLevelOf(event.target) !== "composer") return;
  // Window listeners run after this one, in registration order. Decide once all of them ran.
  setTimeout(() => {
    if (event.defaultPrevented !== markedByElement) return;
    run("focus.up", event);
  }, 0);
}

/**
 * Dispatches the fork keyboard commands for one window: the app, or a thread pop-out while its
 * timeline is mounted. Most run in the capture phase, before the focused element's own key
 * handler. Escape (`focus.up`) waits until every listener had the event, and yields when any of
 * them used it: a menu, an editor, the find bar, the sidebar selection or the pull request page.
 */
export function attachFocusLevelKeys(view: Window, timeline?: TimelineKeys): () => void {
  if (timeline) timelineKeys.add(timeline);
  const known = attachedWindows.get(view);
  if (known) known.count += 1;
  else {
    view.addEventListener("keydown", onCapture, true);
    view.document.addEventListener("keydown", onDocumentEscape);
    attachedWindows.set(view, {
      count: 1,
      detach: () => {
        view.removeEventListener("keydown", onCapture, true);
        view.document.removeEventListener("keydown", onDocumentEscape);
      },
    });
  }
  return () => {
    if (timeline) timelineKeys.delete(timeline);
    const attached = attachedWindows.get(view);
    if (!attached) return;
    attached.count -= 1;
    if (attached.count > 0) return;
    attached.detach();
    attachedWindows.delete(view);
  };
}

/** Fork: the keyboard commands of the app window, and what every window needs to run them. */
export function useFocusLevelShortcuts() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const levelsSetting = useClientSettings((settings) => settings.keyboardFocusLevels);
  const navigate = useNavigate();
  const settingsPageOpen = useLocation({
    select: (location) => location.pathname.startsWith("/settings"),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the key listeners live outside React and read the values of the last render
  useLayoutEffect(() => {
    app.keybindings = keybindings;
    app.navigate = navigate;
    app.settingsPageOpen = settingsPageOpen;
    setFocusLevelsEnabled(levelsSetting);
  });

  // In the layout phase, before the chat listens: it sends a typed letter to the composer, also `u`.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for keys of the app window and answers the command runner while the app is open
  useLayoutEffect(() => {
    const detach = attachFocusLevelKeys(window);
    const stopWatching = watchFocusLevelChanges(() => getClientSettings().focusLevelHighlight);
    const unregisterRunner = registerCommandRunner(
      (command) => isForkCommand(command) && run(command, new KeyboardEvent("keydown")),
    );
    return () => {
      unregisterRunner();
      stopWatching();
      detach();
    };
  }, []);
}
