import type { ForkKeybindingCommand } from "@t3tools/contracts/forkKeybindings";
import {
  ArchiveIcon,
  ArrowUpToLineIcon,
  BellIcon,
  ClockIcon,
  KeyboardIcon,
  LinkIcon,
  type LucideIcon,
  MailOpenIcon,
  MessageSquareTextIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilIcon,
  PinIcon,
  SearchIcon,
  SquareTerminalIcon,
  TextCursorInputIcon,
} from "lucide-react";
import { useNotificationCommands } from "../../forkNotificationKeys";
import { getClientSettings } from "../../hooks/useSettings";
import type { CommandPaletteActionItem } from "../CommandPalette.logic";
import { type FocusLevel, focusLevel } from "./focusLevels";
import {
  hasRegisteredFocusLevelCommand,
  runRegisteredFocusLevelCommand,
} from "./useFocusLevelShortcuts";
import { readIgnoresRead } from "../../upNext/ignoresRead";

const FOCUS_ITEMS: ReadonlyArray<[ForkKeybindingCommand, FocusLevel, string, LucideIcon]> = [
  ["focus.composer", "composer", "Focus composer", TextCursorInputIcon],
  ["focus.timeline", "timeline", "Focus timeline", MessageSquareTextIcon],
  ["focus.sidebar", "sidebar", "Focus sidebar", PanelLeftIcon],
  ["focus.rightPanel", "rightPanel", "Focus right panel", PanelRightIcon],
];

const THREAD_ITEMS: ReadonlyArray<[ForkKeybindingCommand, string, LucideIcon]> = [
  ["thread.archive", "Archive thread", ArchiveIcon],
  ["thread.snooze", "Snooze or wake thread", ClockIcon],
  ["thread.rename", "Rename thread", PencilIcon],
  ["thread.markUnread", "Mark thread unread", MailOpenIcon],
  ["keyboard.cheatSheet", "Show keyboard shortcuts", KeyboardIcon],
];

const SCROLL_ITEMS: ReadonlyArray<[ForkKeybindingCommand, string]> = [
  ["timeline.scrollToReply", "Scroll to last message from the agent"],
  ["timeline.scrollToOwnMessage", "Scroll to last message from you"],
  ["timeline.scrollToUnread", "Scroll to first unread message"],
];

const NOTIFICATION_TITLES = {
  "notification.open": "Open thread of the notification",
  "notification.makeNext": "Make thread of the notification next",
};

/** The palette restores focus as it closes, so a focus move waits until that is done. */
function afterPaletteCloses(run: () => void): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        run();
        resolve();
      }),
    ),
  );
}

/**
 * Fork: command palette items for the focus level commands. A terminal thread has no timeline,
 * and its shell is the composer (`focusLevels.ts`), so the composer item names the terminal. It
 * has no Mark unread either (`readForkThreadMenuState`).
 */
export function useFocusLevelPaletteItems(
  iconClassName: string,
  {
    messageLinks = false,
    terminalThread = false,
  }: { readonly messageLinks?: boolean; readonly terminalThread?: boolean } = {},
): CommandPaletteActionItem[] {
  // An open palette follows a notification that comes or goes.
  const offeredByNotification = useNotificationCommands();
  return [
    // A Settings page with `settingsFind` on registers the command.
    ...(hasRegisteredFocusLevelCommand("settings.find")
      ? [
          {
            kind: "action" as const,
            value: "action:settings.find",
            searchTerms: ["find", "search", "filter", "settings", "page"],
            title: "Find in settings",
            description: "Filter the rows of this settings page",
            icon: <SearchIcon className={iconClassName} />,
            shortcutCommand: "settings.find" as const,
            run: () =>
              afterPaletteCloses(() => void runRegisteredFocusLevelCommand("settings.find")),
          },
        ]
      : []),
    // A terminal thread has no timeline, so it has no message under a timeline cursor either.
    ...(messageLinks && !terminalThread
      ? [
          {
            kind: "action" as const,
            value: "action:timeline.copyMessageLink",
            searchTerms: ["copy", "message", "link", "cursor"],
            title: "Copy message link",
            description: "Copy the message under the timeline cursor",
            icon: <LinkIcon className={iconClassName} />,
            shortcutCommand: "timeline.copyMessageLink" as const,
            run: async () => {
              runRegisteredFocusLevelCommand("timeline.copyMessageLink");
            },
          },
        ]
      : []),
    // An open thread timeline registers the command (`TimelineCursor`).
    ...(getClientSettings().messagePins &&
    !terminalThread &&
    hasRegisteredFocusLevelCommand("timeline.pinMessage")
      ? [
          {
            kind: "action" as const,
            value: "action:timeline.pinMessage",
            searchTerms: ["pin", "unpin", "message", "cursor"],
            title: "Pin or unpin message",
            description: "Pin the message under the timeline cursor",
            icon: <PinIcon className={iconClassName} />,
            shortcutCommand: "timeline.pinMessage" as const,
            run: async () => {
              runRegisteredFocusLevelCommand("timeline.pinMessage");
            },
          },
        ]
      : []),
    // An open timeline registers them (`ForkScrollToMessage`).
    ...SCROLL_ITEMS.filter(([command]) => hasRegisteredFocusLevelCommand(command)).map(
      ([command, title]) => ({
        kind: "action" as const,
        value: `action:${command}`,
        searchTerms: ["jump", "go to", "timeline", "start", "reply", title],
        title,
        icon: <ArrowUpToLineIcon className={iconClassName} />,
        shortcutCommand: command,
        run: () => afterPaletteCloses(() => void runRegisteredFocusLevelCommand(command)),
      }),
    ),
    // Only what the newest notification offers now.
    ...offeredByNotification.map((command) => ({
      kind: "action" as const,
      value: `action:${command}`,
      searchTerms: ["notification", "thread", "up next", NOTIFICATION_TITLES[command]],
      title: NOTIFICATION_TITLES[command],
      icon: <BellIcon className={iconClassName} />,
      shortcutCommand: command,
      run: () => afterPaletteCloses(() => void runRegisteredFocusLevelCommand(command)),
    })),
    ...FOCUS_ITEMS.filter(([, level]) => !(terminalThread && level === "timeline")).map(
      ([command, level, chatTitle, ChatIcon]) => {
        const terminal = terminalThread && level === "composer";
        const title = terminal ? "Focus terminal" : chatTitle;
        const Icon = terminal ? SquareTerminalIcon : ChatIcon;
        return {
          kind: "action" as const,
          value: `action:${command}`,
          searchTerms: ["focus", "keyboard", "move", title],
          title,
          icon: <Icon className={iconClassName} />,
          shortcutCommand: command,
          run: () => afterPaletteCloses(() => void focusLevel(level)),
        };
      },
    ),
    ...THREAD_ITEMS.filter(
      ([command]) => command !== "thread.markUnread" || !(terminalThread || readIgnoresRead()),
    ).map(([command, title, Icon]) => ({
      kind: "action" as const,
      value: `action:${command}`,
      searchTerms: ["thread", title],
      title,
      icon: <Icon className={iconClassName} />,
      shortcutCommand: command,
      run: () => afterPaletteCloses(() => void runRegisteredFocusLevelCommand(command)),
    })),
  ];
}
