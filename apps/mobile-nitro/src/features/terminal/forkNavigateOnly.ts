import { createContext, useContext, useState } from "react";

import { appAtomRegistry } from "../../state/registry.ts";
import { upNextEnabledAtom } from "../upNext/forkUpNextState.ts";

/**
 * Fork: true around a terminal that a link from another app opened. The server starts a missing
 * shell only for an attach that names a folder, so such a terminal attaches without one.
 */
export const NavigateOnly = createContext(false);

/** Gives an attach its folder, unless it may start nothing. */
export function useLaunchFolder() {
  const navigateOnly = useContext(NavigateOnly);
  return (location: { readonly cwd: string; readonly worktreePath: string | null }) => ({
    worktreePath: location.worktreePath,
    cwd: navigateOnly ? undefined : location.cwd,
  });
}

/** True around the main terminal of a terminal thread, which has the line of Up next below it. */
export const WithUpNextLine = createContext(false);

/** The keyboard would cover that line, so with Up next on it opens on a tap. */
export function useAutoFocus(wanted: boolean): boolean {
  const hasLine = useContext(WithUpNextLine);
  const [staysClosed] = useState(() => hasLine && appAtomRegistry.get(upNextEnabledAtom));
  return wanted && !staysClosed;
}
