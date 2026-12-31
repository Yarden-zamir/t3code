/**
 * Fork: the keyboard cursor of each chat, for code outside it that moves the view. Without this, the
 * next key goes on from the old place and scrolls back there.
 */
interface ChatCursor {
  /** The next key starts at this message, which is mounted. */
  readonly startAt: (rowId: string) => void;
}

const cursors = new WeakMap<Element, ChatCursor>();

export function setCursorOfChat(viewport: Element, cursor: ChatCursor | null) {
  if (cursor) cursors.set(viewport, cursor);
  else cursors.delete(viewport);
}

/** The cursor of the chat that `element` is in. None while keyboard focus levels are off. */
export function cursorOfChat(element: Element): ChatCursor | undefined {
  const viewport = element.closest('[data-assistant-citation-viewport="true"]');
  return viewport ? cursors.get(viewport) : undefined;
}
