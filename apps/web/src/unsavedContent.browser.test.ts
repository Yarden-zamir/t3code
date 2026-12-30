import { describe, expect, it } from "vite-plus/test";

import { joinUnsavedContent } from "./unsavedContent";
import { unsavedContent } from "./windowContent";

describe("unsavedContent", () => {
  it("names each kind of content once, only while something holds it", () => {
    let typed = false;
    const leaveComment = joinUnsavedContent("a comment on a file", () => typed);
    const leaveOther = joinUnsavedContent("a comment on a file", () => true);
    const leaveFile = joinUnsavedContent("a dictation", () => true);
    expect(unsavedContent()).toEqual(["a comment on a file", "a dictation"]);
    leaveOther();
    expect(unsavedContent()).toEqual(["a dictation"]);
    typed = true;
    expect(unsavedContent()).toEqual(["a comment on a file", "a dictation"]);
    leaveComment();
    leaveFile();
    expect(unsavedContent()).toEqual([]);
  });

  it("sees text in an open form, not an empty one or a settings page", () => {
    const page = document.createElement("div");
    document.body.append(page);
    try {
      page.innerHTML = '<div role="dialog"><textarea></textarea></div>';
      expect(unsavedContent()).toEqual([]);
      page.querySelector("textarea")!.value = "a prompt";
      expect(unsavedContent()).toEqual(["text in an open form"]);
      page.hidden = true;
      expect(unsavedContent()).toEqual([]);
      page.hidden = false;
      page.firstElementChild!.setAttribute("data-app-modal", "");
      expect(unsavedContent()).toEqual([]);
      page.querySelector("textarea")!.focus();
      expect(unsavedContent()).toEqual(["text in an open form"]);
    } finally {
      page.remove();
    }
  });
});
