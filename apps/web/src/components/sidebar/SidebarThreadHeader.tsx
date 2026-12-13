import { T, useGT } from "gt-react";
import { HistoryIcon, XIcon } from "lucide-react";

import { AppIcon } from "../AppIcon";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ShortcutHint, ShortcutSharedTrigger, ShortcutTrigger } from "../focusLevels/ShortcutHint";
import type { KeybindingCommand } from "@t3tools/contracts";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuItemLabel, MenuSeparator } from "../ui/menu";
import { textDirection } from "~/textDirection";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  /** Fork: the Filter menu, which also sets the project scope. */
  projectScope: ReactNode;
  /** Fork: the new terminal thread button, rendered before the new thread button. */
  terminalThreadButton?: ReactNode;
  onNewProject: () => void;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadCommand: KeybindingCommand;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  terminalThreadButton,
  onNewProject,
  onNewThread,
  newThreadDisabled,
  newThreadCommand,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const history = useSearchQueryHistoryStore();
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const newThreadLabel = (
    <>
      {gt`New thread`}
      <ShortcutHint command={newThreadCommand} />
    </>
  );

  return (
    <div className="isolate flex items-center gap-1">
      {/* Fork: the search key works while the sidebar has focus, so the hint reads that context.
          The hint opens below the field, so it stays off while results show there. */}
      <Tooltip disabled={resultsVisible}>
        <ShortcutTrigger
          command="sidebar.search"
          context={{ sidebarFocus: true }}
          render={
            <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70" />
          }
        >
          <AppIcon slot="sidebar.search" className="text-(--sidebar-icon-color)" />
          <SidebarInput
            ref={searchInputRef}
            nativeInput
            type="search"
            dir={textDirection(searchQuery) ?? "auto"}
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={gt({ context: "search field placeholder" })`Search`}
            aria-label={gt`Search threads`}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={resultsVisible}
            aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
            aria-activedescendant={
              activeResultExists
                ? `sidebar-thread-search-result-${activeSearchResultIndex}`
                : undefined
            }
            className="min-w-0 flex-1"
          />
          {history.queries.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt`Recent searches`}
                  />
                }
              >
                <HistoryIcon className="size-3" />
              </MenuTrigger>
              <MenuPopup align="end" finalFocus={searchInputRef}>
                {history.queries.map((query) => (
                  <MenuItem key={query} onClick={() => onSearchQueryChange(query)}>
                    <MenuItemLabel dir={textDirection(query)}>{query}</MenuItemLabel>
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem
                  onClick={() => {
                    onSearchQueryChange("");
                    history.clear();
                  }}
                >
                  <MenuItemLabel>{gt`Clear search history`}</MenuItemLabel>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          {isSearching ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    className="shrink-0"
                    aria-label={gt`Clear thread search`}
                    onClick={() => {
                      onClearSearch();
                      searchInputRef.current?.focus();
                    }}
                  />
                }
              >
                <XIcon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Clear search</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </ShortcutTrigger>
        <TooltipPopup side="bottom">
          {gt`Search threads`}
          <ShortcutHint command="sidebar.search" context={{ sidebarFocus: true }} />
        </TooltipPopup>
      </Tooltip>
      <div className="flex shrink-0 items-center">
        {hasProjects ? (
          <>
            {projectScope}
            <SidebarHeaderIconButton label={gt`Add project`} onClick={onNewProject}>
              <AppIcon slot="sidebar.add-project" />
            </SidebarHeaderIconButton>
          </>
        ) : null}
        {terminalThreadButton}
        <SidebarHeaderIconButton
          label={gt`New thread`}
          command={newThreadCommand}
          tooltip={
            showNewThreadInProjectHint ? (
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">
                  {gt`New thread in current project: Shift+click`}
                  <ShortcutHint command="chat.newLocal" />
                </span>
              </span>
            ) : (
              newThreadLabel
            )
          }
          disabled={newThreadDisabled}
          onClick={onNewThread}
        >
          <AppIcon slot="sidebar.new-thread" />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  command = null,
  shortcutContext,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  /** The keybinding command that the button runs; its key shows in `tooltip`. */
  command?: KeybindingCommand | null;
  /** Fork: the context that the key of `command` needs, such as `sidebarFocus`. */
  shortcutContext?: ComponentProps<typeof ShortcutSharedTrigger>["context"];
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <ShortcutSharedTrigger
      command={command}
      {...(shortcutContext === undefined ? {} : { context: shortcutContext })}
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </ShortcutSharedTrigger>
  );
}
