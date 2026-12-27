import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { type M, msg } from "gt-react";

import { THREAD_ARCHIVE_BLOCK_REASON } from "../components/threadActionMenu.logic";
import { toastManager } from "../components/ui/toast";
import { readForkThreadMenuState } from "./useForkTerminalThreadState";

/**
 * Fork: refuses Archive with its reason in a toast. Every entry point checks this before it asks
 * for confirmation: a key or the command palette picks Archive without a menu that shows it
 * disabled, so they must not do nothing. A program can also start between a menu and its click.
 */
export function refuseBlockedArchive(thread: EnvironmentThreadShell, m: M): boolean {
  const block = readForkThreadMenuState(thread).archiveBlock;
  if (block === null) return false;
  toastManager.add({
    type: "warning",
    title: m(msg("Cannot archive this thread now")),
    description: m(THREAD_ARCHIVE_BLOCK_REASON[block].message),
  });
  return true;
}
