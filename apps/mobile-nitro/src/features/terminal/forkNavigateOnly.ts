import { createContext, useContext } from "react";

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
