import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isTerminalThread, terminalThreadShell } from "@t3tools/contracts/forkTerminalThreads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadShells } from "../state/threads";

const NO_THREAD_SHELL_ATOM = Atom.make<EnvironmentThreadShell | null>(null);

/**
 * Fork: the shell of a terminal thread (`undefined` for the default shell), or `null` for any other
 * thread. It selects only this, so other shell updates re-render nothing.
 */
export function useTerminalThreadShell(ref: ScopedThreadRef | null): string | undefined | null {
  return useAtomValue(
    ref === null ? NO_THREAD_SHELL_ATOM : environmentThreadShells.threadShellAtom(ref),
    (shell) =>
      shell !== null && isTerminalThread(shell)
        ? terminalThreadShell(shell.modelSelection.model)
        : null,
  );
}
