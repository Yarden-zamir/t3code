// Fork: the sidebar owns the thread order, so the composer asks it to open the next unread thread.
const EVENT_NAME = "t3code:open-next-unread-thread";

/** Returns true when the sidebar opened a thread; a listener cancels the event to say so. */
export function requestNextUnreadThread(): boolean {
  if (typeof window === "undefined") return false;
  return !window.dispatchEvent(new Event(EVENT_NAME, { cancelable: true }));
}

export function subscribeNextUnreadThreadRequest(openNextUnread: () => boolean): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    if (openNextUnread()) event.preventDefault();
  };
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}
