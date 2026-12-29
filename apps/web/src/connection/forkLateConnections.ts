import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { savedConnectionsAtom } from "./forkSavedConnections";

const RELOADED_KEY = "t3code:fork:late-connections-reloaded";

/** Once per window, so a keychain that is always slow cannot reload forever. */
function mayReload(): boolean {
  if (sessionStorage.getItem(RELOADED_KEY)) return false;
  sessionStorage.setItem(RELOADED_KEY, "1");
  return true;
}

/**
 * Fork: the Mac keychain answered after the app opened, and only a new page connects the saved
 * machines. Nobody touched this page while macOS asked for the password, so the page loads again by
 * itself. After a click or a key press, it asks.
 */
export function useLateConnections() {
  const m = useMessages();
  const isTouched = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the window for the first click, key press or dictated text
  useEffect(() => {
    const abort = new AbortController();
    const touch = () => {
      isTouched.current = true;
      abort.abort();
    };
    for (const type of ["pointerdown", "keydown", "input"]) {
      window.addEventListener(type, touch, { capture: true, signal: abort.signal });
    }
    return () => abort.abort();
  }, []);
  const isLate = useAtomValue(savedConnectionsAtom) === "loaded";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the answer of the macOS password window starts it, and no event of this page does
  useEffect(() => {
    if (!isLate) return;
    if (!isTouched.current && mayReload()) return window.location.reload();
    const toastId = toastManager.add({
      type: "info",
      title: m(msg("The saved connections are ready")),
      description: m(msg("Reload the window to use the connections to other machines.")),
      timeout: 0,
      actionProps: { children: m(msg("Reload")), onClick: () => window.location.reload() },
    });
    return () => toastManager.close(toastId);
  }, [isLate, m]);
}
