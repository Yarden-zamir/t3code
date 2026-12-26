import { GitForkIcon, NetworkIcon, SquareTerminalIcon, UsersIcon } from "lucide-react";
import type { ComponentType } from "react";

import type { ForkSettingsPath } from "./forkSettingsSearch";

/** Fork: the sidebar icons of the pages that the fork adds. */
export const FORK_SETTINGS_ICONS: Readonly<
  Record<ForkSettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/accounts": UsersIcon,
  "/settings/terminal": SquareTerminalIcon,
  "/settings/machines": NetworkIcon,
  "/settings/fork": GitForkIcon,
};

/** Fork: pages about one machine, which show the picker for a single environment. */
export const isForkMachinePage = (pathname: string): boolean =>
  pathname === "/settings/accounts" || pathname === "/settings/machines";
