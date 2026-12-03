import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { isEditableFocused } from "../lib/editableFocus";
import { useStableCallback } from "./useStableCallback";

const OPEN_LAYER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Fork: returns the callback for `TerminalViewport`'s `onSurfaceInput`. It focuses the first
 * surface of the terminal, but not over a text field the user moved to. While a dialog or menu
 * has focus (the picker that opened the terminal is often still closing), it waits for focus to
 * leave that layer. Limit: it waits until unmount; add a deadline if a late grab surprises users.
 */
export function useGrabTerminalFocus(): (input: HTMLTextAreaElement) => void {
  const grabbed = useRef(false);
  const stopWaiting = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- removes the document focus listeners on unmount
  useEffect(() => () => stopWaiting.current?.(), []);
  return useStableCallback((input: HTMLTextAreaElement) => {
    if (grabbed.current) return;
    grabbed.current = true;
    const grab = () => {
      const active = document.activeElement;
      if (active?.closest(OPEN_LAYER_SELECTOR) != null) return false;
      if (active !== input && isEditableFocused(active)) return true;
      if (input.isConnected) input.focus();
      return true;
    };
    if (grab()) return;
    let timer: number | undefined;
    // A closing layer moves focus to its trigger, or drops it to the page, after the event.
    const onFocusChange = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (grab()) stop();
      }, 0);
    };
    const stop = () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocusChange, true);
      document.removeEventListener("focusout", onFocusChange, true);
      stopWaiting.current = null;
    };
    document.addEventListener("focusin", onFocusChange, true);
    document.addEventListener("focusout", onFocusChange, true);
    stopWaiting.current = stop;
  });
}

const TERMINAL_INPUT_SELECTOR = "[data-terminal-owner] textarea";

/**
 * Focus on the page, or on a header button that opened a layer, types nothing. There the terminal
 * that had focus last gets it back (the main terminal at first). A terminal that went away (a
 * closed drawer terminal) gets nothing, because its owner moves the focus.
 */
function returnFocusToTerminal(
  header: HTMLElement | null,
  lastTerminal: HTMLElement | null,
  focusMainTerminal: () => void,
) {
  const active = document.activeElement;
  const onPage = active === null || active === document.body;
  const onHeaderButton =
    active !== null &&
    header?.contains(active) === true &&
    active.closest(OPEN_LAYER_SELECTOR) === null &&
    !isEditableFocused(active);
  if (!onPage && !onHeaderButton) return;
  if (lastTerminal === null) focusMainTerminal();
  else if (lastTerminal.isConnected) lastTerminal.focus();
}

/**
 * Fork: returns focus to a terminal thread's terminal when the focused element goes away (dialog,
 * menu, palette, unmounted control), but not when the user moved focus. A menu that never takes
 * focus calls the returned function on close. Limit: Firefox and Safari report no focus loss for a
 * removed element; there the next printable key still reaches the shell (`typeIntoComposer`).
 */
export function useReturnFocusToTerminal(input: {
  readonly headerRef: RefObject<HTMLElement | null>;
  readonly focusMainTerminal: () => void;
}): () => void {
  const latest = useRef(input);
  useLayoutEffect(() => {
    latest.current = input;
  });
  const lastTerminal = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches(TERMINAL_INPUT_SELECTOR)) {
        lastTerminal.current = event.target;
      }
    };
    const onFocusOut = (event: FocusEvent) => {
      const lost = event.target;
      if (!(lost instanceof Element) || lost.matches(TERMINAL_INPUT_SELECTOR)) return;
      const fromLayer = lost.closest(OPEN_LAYER_SELECTOR) !== null;
      window.clearTimeout(timer);
      // A closing layer gives focus back to its trigger, and a control unmounts, after this event.
      timer = window.setTimeout(() => {
        if (!fromLayer && lost.isConnected) return;
        returnFocusToTerminal(
          latest.current.headerRef.current,
          lastTerminal.current,
          latest.current.focusMainTerminal,
        );
      }, 0);
    };
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, []);
  return useStableCallback(() =>
    returnFocusToTerminal(
      latest.current.headerRef.current,
      lastTerminal.current,
      latest.current.focusMainTerminal,
    ),
  );
}
