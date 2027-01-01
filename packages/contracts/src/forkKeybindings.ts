import * as Schema from "effect/Schema";

/**
 * Fork: `skill.<name>.run` sends `$<name>` in the open thread. The name keeps the characters of a
 * `$` mention, so a plugin skill such as `tools:review` needs no escaping.
 */
export const SKILL_RUN_COMMAND_PATTERN = Schema.TemplateLiteral([
  Schema.Literal("skill."),
  Schema.NonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+)*$/)),
  Schema.Literal(".run"),
]);
export type SkillRunCommand = typeof SKILL_RUN_COMMAND_PATTERN.Type;
const isSkillRunCommand = Schema.is(SKILL_RUN_COMMAND_PATTERN);

export const commandForSkill = (name: string): SkillRunCommand => `skill.${name}.run`;

export function skillNameFromCommand(command: string): string | null {
  // Shortcut matching calls this on keystrokes, and the schema check is slow.
  if (!command.startsWith("skill.") || !isSkillRunCommand(command)) return null;
  return command.slice("skill.".length, -".run".length);
}

/**
 * Fork: keybinding commands for focus levels, the sidebar and timeline cursors, thread actions
 * and approvals. `keybindings.ts` spreads them into the upstream command list.
 */

export const SIDEBAR_TAB_JUMP_KEYBINDING_COMMANDS = [
  "sidebar.tab.1",
  "sidebar.tab.2",
  "sidebar.tab.3",
  "sidebar.tab.4",
  "sidebar.tab.5",
  "sidebar.tab.6",
  "sidebar.tab.7",
  "sidebar.tab.8",
  "sidebar.tab.9",
] as const;
export type SidebarTabJumpKeybindingCommand = (typeof SIDEBAR_TAB_JUMP_KEYBINDING_COMMANDS)[number];

export const FORK_KEYBINDING_COMMANDS = [
  "focus.up",
  "focus.left",
  "focus.right",
  "focus.composer",
  "focus.timeline",
  "focus.sidebar",
  "focus.rightPanel",
  "sidebar.previousItem",
  "sidebar.nextItem",
  "sidebar.openItem",
  "sidebar.previousTab",
  "sidebar.nextTab",
  "sidebar.search",
  "sidebar.filter",
  ...SIDEBAR_TAB_JUMP_KEYBINDING_COMMANDS,
  "timeline.previous",
  "timeline.next",
  "timeline.deeper",
  "timeline.shallower",
  "timeline.extendUp",
  "timeline.extendDown",
  "timeline.extendLeft",
  "timeline.extendRight",
  "timeline.previousMessage",
  "timeline.nextMessage",
  "timeline.previousThing",
  "timeline.nextThing",
  "timeline.cite",
  "timeline.citeWithNote",
  "timeline.copyMessageLink",
  "timeline.pinMessage",
  "timeline.jumpToLatest",
  "thread.archive",
  "thread.snooze",
  "thread.rename",
  "thread.markUnread",
  "sideChat.openAsThread",
  "approval.approve",
  "approval.alwaysAllow",
  "approval.decline",
  "rightPanel.previousTab",
  "rightPanel.nextTab",
  "settings.open",
  "settings.find",
  "keyboard.cheatSheet",
  "notification.open",
  "notification.makeNext",
  "chat.newTerminal",
  "chat.newTerminalLocal",
  "chat.compactContext",
  "composer.toggleCompactBeforeSend",
  "composer.sendAndNextUnread",
  "thread.nextUnread",
  "commandPalette.actions",
  "commandPalette.threads",
  "timeline.scrollToReply",
  "timeline.scrollToOwnMessage",
  "timeline.scrollToUnread",
] as const;
export type ForkKeybindingCommand = (typeof FORK_KEYBINDING_COMMANDS)[number];
