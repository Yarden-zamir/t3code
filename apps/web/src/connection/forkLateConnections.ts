import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { isConfirmDialogActive } from "../confirmDialog";
import { reloadWindow } from "../reloadWindow";
import { unsavedContent } from "../windowContent";
import { isPageTouched, savedConnectionsAtom } from "./forkSavedConnections";

const RELOADED_KEY = "t3code:fork:late-connections-reloaded";

/**
 * Only when a reload loses nothing: no input, no file on its way into a message, and no question
 * that a link opened. Once per window, so a keychain that is always slow cannot reload forever.
 */
function mayReload(): boolean {
  if (isPageTouched() || unsavedContent().length > 0 || isConfirmDialogActive()) return false;
  if (sessionStorage.getItem(RELOADED_KEY)) return false;
  sessionStorage.setItem(RELOADED_KEY, "1");
  return true;
}

/**
 * Fork: the Mac keychain answered after the app opened, and only a new page connects the saved
 * machines. Nobody touched this page while macOS asked for the password, so the page loads again by
 * itself. Otherwise it asks.
 */
export function useLateConnections() {
  const m = useMessages();
  const isLate = useAtomValue(savedConnectionsAtom) === "loaded";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the answer of the macOS password window starts it, and no event of this page does
  useEffect(() => {
    if (!isLate) return;
    if (mayReload()) return window.location.reload();
    const toastId = toastManager.add({
      type: "info",
      title: m(msg("The saved connections are ready")),
      description: m(msg("Reload the window to use the connections to other machines.")),
      timeout: 0,
      actionProps: { children: m(msg("Reload")), onClick: () => void reloadWindow() },
    });
    return () => toastManager.close(toastId);
  }, [isLate, m]);
}
