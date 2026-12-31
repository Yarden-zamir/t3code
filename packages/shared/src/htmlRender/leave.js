import { KEY_DOWN_METHOD } from "./protocol.ts";

/**
 * Fork: Shift+Escape and F6 leave the page also when it uses Escape itself. The page never gets
 * these keys, so this has to run before its own scripts.
 */
export function listenForLeave() {
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted || event.isComposing) return;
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
