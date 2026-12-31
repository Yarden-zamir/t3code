/**
 * Fork: the keyboard cursor of each chat, for code outside it that moves the view. Without this, the
 * next key goes on from the old place and scrolls back there.
 */
interface ChatCursor {
  /** The next key starts at this message, which is mounted. */
  readonly startAt: (rowId: string) => void;
  /** The whole chat is the place again: no message is selected, and the arrows scroll. */
  readonly leaveChat: () => void;
}

const cursors = new WeakMap<Element, ChatCursor>();
const endScrolls = new WeakMap<Element, () => void>();
const viewportOf = (element: Element) =>
  element.closest('[data-assistant-citation-viewport="true"]');

export function setCursorOfChat(viewport: Element, cursor: ChatCursor | null) {
  if (cursor) cursors.set(viewport, cursor);
  else cursors.delete(viewport);
}

/** The cursor of the chat that `element` is in. None while keyboard focus levels are off. */
export function cursorOfChat(element: Element): ChatCursor | undefined {
  const viewport = viewportOf(element);
  return viewport ? cursors.get(viewport) : undefined;
}

/** What "Scroll to end" does in the chat that `element` is in, for its key. */
export function setScrollToEndOfChat(element: Element, scrollToEnd: () => void) {
  const viewport = viewportOf(element);
  if (viewport) endScrolls.set(viewport, scrollToEnd);
}

export function scrollChatToEnd(viewport: Element) {
  endScrolls.get(viewport)?.();
}
