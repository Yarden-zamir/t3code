/**
 * Fork: whether the browser selection of a document is the one that the keyboard cursor made. The
 * Cite prompt then stays away: it would cover the next lines, and Enter cites already. Upstream
 * chat code imports this module, so it stays small.
 */
import { readHtmlRenderKeyDown } from "@t3tools/shared/htmlRender";

let owner: { readonly document: Document; promptAllowed: boolean } | null = null;

export function setCursorSelection(document: Document | null) {
  owner = document && { document, promptAllowed: false };
}

export function hidesCitePrompt(document: Document): boolean {
  return owner !== null && owner.document === document && !owner.promptAllowed;
}

/** The key of the prompt's own Cite command acts through the prompt, so that press shows it. */
export function allowCitePrompt() {
  if (owner) owner.promptAllowed = true;
}

/** An inline page reports an Escape that it did not use. The cursor takes the focus back. */
export const LEAVE_PAGE_EVENT = "t3-reading-leave-page";

export function leavePage(frame: HTMLIFrameElement) {
  const view = frame.ownerDocument.defaultView ?? window;
  frame.dispatchEvent(new view.CustomEvent(LEAVE_PAGE_EVENT, { bubbles: true }));
}

/** Whether a message of an MCP app is that Escape. An app can only say so while it has the focus. */
export function leavesPage(frame: HTMLIFrameElement, message: unknown): boolean {
  if (readHtmlRenderKeyDown(message)?.key !== "Escape") return false;
  if (frame.ownerDocument.activeElement === frame) leavePage(frame);
  return true;
}
