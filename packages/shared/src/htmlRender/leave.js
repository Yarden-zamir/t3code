import { KEY_DOWN_METHOD, LEAVE_KEYS_METHOD } from "./protocol.ts";

/**
 * Fork: Shift+Escape and F6 leave a page that a person entered with the keyboard, also when it uses
 * Escape itself. The app says when that is. At any other time the keys are the page's own. The
 * listener has to be there before the scripts of the page, so it cannot wait for that message.
 */
export function listenForLeave() {
  let entered = false;
  window.addEventListener(
    "message",
    (event) => {
      if (event.source !== window.parent || event.data?.method !== LEAVE_KEYS_METHOD) return;
      event.stopImmediatePropagation();
      entered = event.data.params?.entered === true;
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (!entered || !event.isTrusted || event.isComposing) return;
      if (!(event.key === "F6" || (event.key === "Escape" && event.shiftKey))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      const params = { key: "Escape", code: "Escape" };
      window.parent.postMessage({ jsonrpc: "2.0", method: KEY_DOWN_METHOD, params }, "*");
    },
    true,
  );
}
