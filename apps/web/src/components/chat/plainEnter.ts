/** Fork: the editor takes this key first, for a menu, a code block or a phone keyboard's new line. */
export const isPlainEnter = (event: KeyboardEvent) =>
  event.key === "Enter" && !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);
