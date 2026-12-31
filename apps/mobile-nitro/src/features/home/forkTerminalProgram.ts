import {
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadListRowStatus as resolveStatus } from "@t3tools/client-runtime/state/thread-list";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { alert, confirm } from "../../ui/uikit.ts";

type Thread = Pick<EnvironmentThreadShell, "terminal">;

/** Fork: why Archive refuses a terminal thread whose program still runs, or null. */
export const programBlocksArchive = (thread: Thread): string | null =>
  thread.terminal?.running === true
    ? m(msg("A program runs in its terminal, and archive would end it. Stop the program first."))
    : null;

/** Tells why Archive refuses the thread. False when it may go on. */
export function refusesArchive(thread: Thread, title: string): boolean {
  const reason = programBlocksArchive(thread);
  if (reason !== null) alert(title, reason);
  return reason !== null;
}

/**
 * Fork: asks before a delete that ends the programs of terminal threads. The question then also
 * says so.
 */
export function confirmEndingPrograms(
  threads: ReadonlyArray<Thread>,
  question: Parameters<typeof confirm>[0],
): Promise<boolean> {
  if (!threads.some((thread) => thread.terminal?.running)) return confirm(question);
  const notice =
    threads.length === 1
      ? m(msg("A program runs in its terminal. Delete ends it."))
      : m(msg("Programs run in some of these terminals. Delete ends them."));
  return confirm({ ...question, message: `${question.message} ${notice}` });
}

/** Fork: the question to remove a project, which also says when it ends programs in terminals. */
export function withProjectProgramNotice(
  projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id">>,
  question: string,
): string {
  const running = appAtomRegistry
    .get(environmentThreadShells.threadShellsAtom)
    .some(
      (thread) =>
        thread.terminal?.running === true &&
        projects.some(
          (project) =>
            project.environmentId === thread.environmentId && project.id === thread.projectId,
        ),
    );
  return running
    ? `${question} ${m(msg("Programs run in terminals of this project. Removing it ends them."))}`
    : question;
}

/** Fork: the row status, which the main terminal of a terminal thread fills in while no run does. */
export const resolveThreadListRowStatus = (
  thread: Parameters<typeof resolveStatus>[0] &
    Pick<EnvironmentThreadShell, "terminal" | "lastVisitedAt">,
) =>
  terminalThreadRowStatus(
    resolveStatus(thread),
    terminalThreadStatusLabel(thread.terminal, thread.lastVisitedAt),
  );
