import { expect, it } from "vite-plus/test";

import { observeQuestionHeader, takesNextKey } from "./emptyComposerAdvance";

// Leaving a thread by accident hides a question, so the key must stay out of every other control.
it("goes on only where no control owns the key", () => {
  const root = document.createElement("div");
  using _cleanup = { [Symbol.dispose]: () => root.remove() };
  root.innerHTML = `
    <button id="header" data-pending-user-input-toggle="expanded"></button>
    <div id="chat" tabindex="-1"><div data-slot="composer-shell">
      <div id="composer" data-testid="composer-editor"></div><button id="option"></button></div></div>
    <div data-side-chat-pane=""><div id="side" data-testid="composer-editor"></div></div>
    <div data-up-next-line=""><button id="line"></button></div>
    <div class="xterm"><textarea id="terminal"></textarea></div>
    <div role="dialog"><div id="dialog" tabindex="-1"></div><button id="dialog-button"></button></div>
    <div role="menu"><div id="menu-item" role="menuitem" tabindex="-1"></div></div>
    <input id="search" /><div id="file-editor" contenteditable="true"></div>
    <button id="button"></button><a id="link" href="#"></a>`;
  document.body.append(root);
  const takes = (hasModifier: boolean) =>
    [...root.querySelectorAll("[id]")]
      .filter((element) => takesNextKey(element, hasModifier))
      .map(({ id }) => id);
  expect(takesNextKey(document.body, false)).toBe(true);
  expect(takes(false)).toEqual(["header", "chat", "composer"]);
  expect(takes(true)).toEqual(["header", "chat", "composer", "line"]);

  // The user tabs to the header of the question: Enter folds it again.
  observeQuestionHeader(new KeyboardEvent("keydown", { key: "Tab" }));
  expect(takes(false)).toEqual(["chat", "composer"]);
});
