import { msg } from "gt-react";
import { MessagesSquareIcon, SquareChevronRightIcon } from "lucide-react";

import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import type { MessageResolver } from "../i18n/messages";
import type { CommandHandlers } from "../shortcuts/dispatcher";
import type { CommandPaletteActionItem } from "./CommandPalette.logic";
import {
  COMMAND_PALETTE_FILTER_COMMAND_IDS,
  COMMAND_PALETTE_FILTER_COMMANDS,
  commandPaletteFilterPrefix,
} from "./forkCommandPaletteFilter";

type FilterCommand = keyof typeof COMMAND_PALETTE_FILTER_COMMANDS;

function openFilteredPalette(command: FilterCommand): void {
  dispatchCommandPalette({
    _tag: "OpenSearch",
    query: commandPaletteFilterPrefix(COMMAND_PALETTE_FILTER_COMMANDS[command]),
  });
}

/** Fork: keys that open the palette with `>` or `@` typed; a second press closes the palette. */
export function commandPaletteFilterHandlers(): CommandHandlers {
  return Object.fromEntries(
    COMMAND_PALETTE_FILTER_COMMAND_IDS.map((command) => [
      command,
      (event: KeyboardEvent) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const { open, mode, openIntent } = useCommandPaletteStore.getState();
        const prefix = commandPaletteFilterPrefix(COMMAND_PALETTE_FILTER_COMMANDS[command]);
        if (
          open &&
          mode === "command" &&
          openIntent?.kind === "search" &&
          openIntent.query === prefix
        ) {
          dispatchCommandPalette({ _tag: "SetOpen", open: false });
          return;
        }
        openFilteredPalette(command);
      },
    ]),
  );
}

const ITEMS = [
  {
    command: "commandPalette.actions",
    title: msg("Search actions"),
    description: msg("Type > to show only actions"),
    searchTerms: ["search actions", "commands", "filter"],
    Icon: SquareChevronRightIcon,
  },
  {
    command: "commandPalette.threads",
    title: msg("Search threads"),
    description: msg("Type @ to show only threads"),
    searchTerms: ["search threads", "chats", "messages", "filter"],
    Icon: MessagesSquareIcon,
  },
] as const;

/** Fork: palette rows for the two prefix filters, each with its own keybinding. */
export function commandPaletteFilterItems(
  iconClassName: string,
  resolve: MessageResolver,
): CommandPaletteActionItem[] {
  return ITEMS.map(({ command, title, description, searchTerms, Icon }) => ({
    kind: "action",
    value: `action:${command}`,
    searchTerms: [...searchTerms],
    title: resolve(title),
    description: resolve(description),
    icon: <Icon className={iconClassName} />,
    keepOpen: true,
    shortcutCommand: command,
    run: async () => openFilteredPalette(command),
  }));
}
