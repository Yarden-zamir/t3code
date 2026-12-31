/**
 * Fork: the inline page (HTML or MCP app) that a person entered with the keyboard cursor. Only such
 * a page gives the focus back on Escape, and only while it is entered do the page and the desktop
 * app listen for the keys that always leave it. Upstream chat code imports this module, so it stays
 * small.
 */
import {
  HTML_RENDER_FULLSCREEN_PARAM,
  htmlRenderLeaveKeysMessage,
  readHtmlRenderKeyDown,
} from "@t3tools/shared/htmlRender";

import { registerMenuAction } from "../../../shortcuts/dispatcher";

let page: {
  readonly frame: HTMLIFrameElement;
  readonly leave: () => void;
  readonly stop: () => void;
} | null = null;

/** False for a page that opened while the setting was off. It has no script that gives the focus back. */
export const canEnterPage = (frame: Element) =>
  URL.parse((frame as HTMLIFrameElement).src)?.searchParams.has(HTML_RENDER_FULLSCREEN_PARAM) ===
  true;

export const isEnteredPage = (frame: Element) => page?.frame === frame;

/** `within`: only when the page is in there, such as a chat that closes. */
export function forgetPage(within?: Node) {
  if (within && !within.contains(page?.frame ?? null)) return;
  page?.stop();
  page = null;
}

export function enterPage(
  frame: HTMLIFrameElement,
  post: (message: unknown) => void,
  leave: () => void,
) {
  if (page?.frame === frame) return;
  forgetPage();
  const say = (entered: boolean) => post(htmlRenderLeaveKeysMessage(entered));
  // A page can still load, or load again, while it has the focus.
  const onLoad = () => say(true);
  const onBlur = () =>
    queueMicrotask(() => {
      // The window lost the focus when the frame still is the active element.
      if (page?.frame === frame && frame.ownerDocument.activeElement !== frame) forgetPage();
    });
  const tellDesktop = window.desktopBridge?.preview?.forkSetInlinePageEntered;
  frame.addEventListener("load", onLoad);
  frame.addEventListener("blur", onBlur);
  say(true);
  void tellDesktop?.(true);
  page = {
    frame,
    leave,
    stop: () => {
      frame.removeEventListener("load", onLoad);
      frame.removeEventListener("blur", onBlur);
      say(false);
      void tellDesktop?.(false);
    },
  };
}

/** Gives the focus back to the chat. False when the page was not entered by key. */
export function leavePage(frame = page?.frame): boolean {
  if (!page || page.frame !== frame) return false;
  const { leave } = page;
  const focused = frame.ownerDocument.activeElement === frame;
  forgetPage();
  if (focused) leave();
  return focused;
}

/** Whether a message of an MCP app is an Escape that it did not use, and that left it. */
export const leavesPage = (frame: HTMLIFrameElement, message: unknown): boolean =>
  readHtmlRenderKeyDown(message)?.key === "Escape" && leavePage(frame);

// The desktop app sees the key before the page does, so this works when the page hangs.
registerMenuAction("leave-inline-page", () => void leavePage());
