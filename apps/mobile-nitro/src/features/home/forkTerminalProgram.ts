import {
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";

type Thread = Pick<EnvironmentThreadShell, "terminal">;

/** Fork: why Archive refuses a terminal thread whose program still runs, or null. */
export const programBlocksArchive = (thread: Thread): string | null =>
  thread.terminal?.running === true
    ? m(msg("A program runs in its terminal, and archive would end it. Stop the program first."))
    : null;

/** Fork: the delete question, which also says that a program that runs in the terminal ends. */
export const withProgramNotice = (thread: Thread, question: string): string =>
  thread.terminal?.running === true
    ? `${question} ${m(msg("A program runs in its terminal. Delete ends it."))}`
    : question;

/** Fork: the row status of a terminal thread, which its main terminal fills in while no run does. */
export const terminalRowStatus = <Status extends Parameters<typeof terminalThreadRowStatus>[0]>(
  thread: Pick<EnvironmentThreadShell, "terminal" | "lastVisitedAt">,
  status: Status,
) =>
  terminalThreadRowStatus(status, terminalThreadStatusLabel(thread.terminal, thread.lastVisitedAt));
