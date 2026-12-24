import { useAtomMount } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { terminalThreadState } from "@t3tools/client-runtime/state/fork-terminal-threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { KnownTerminalSession } from "@t3tools/client-runtime/state/terminal";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import { useEffect } from "react";

import { useAppActive } from "../../lib/appState";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadVisitTracker } from "../threads/threadVisitTracker";

/**
 * Fork: the terminal screen of a terminal thread is the view of that thread, so it records the
 * visit like the chat does. Attention in the main terminal that the user sees also counts as a
 * visit at its server time, as on the web screen, because a bell does not update the thread.
 */
export function useForkTerminalThreadVisit(input: {
  readonly thread: EnvironmentThreadShell;
  readonly terminalId: string;
  readonly sessions: ReadonlyArray<KnownTerminalSession> | null;
}): void {
  const { thread } = input;
  const terminalThread = isTerminalThread(thread);
  useAtomMount(
    threadVisitTracker(
      terminalThread ? { environmentId: thread.environmentId, threadId: thread.id } : null,
    ),
  );

  const summary =
    terminalThread && input.terminalId === DEFAULT_TERMINAL_ID
      ? (input.sessions?.find((session) => session.target.terminalId === DEFAULT_TERMINAL_ID)?.state
          .summary ?? null)
      : null;
  // A failed start counts like attention. It is the last update of the session, so it is later.
  const seenAt = (summary ? terminalThreadState(summary).failedAt : null) ?? summary?.attention?.at;
  const focused = useIsFocused();
  const appActive = useAppActive();
  const viewing = focused && appActive;
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const { environmentId, id: threadId } = thread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server that the user saw new terminal attention
  useEffect(() => {
    if (seenAt === undefined || !viewing) return;
    void visitThread({ environmentId, input: { threadId, visitedAt: seenAt } });
  }, [environmentId, seenAt, threadId, viewing, visitThread]);
}
