import { injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { HTML_RENDER_FULLSCREEN_PARAM } from "@t3tools/shared/htmlRender";
import { enterPage, forgetPage, leavesPage } from "../focusLevels/reading/enteredPage";
import { attachMcpAppDocumentLink } from "./mcpAppDocumentLink";

const PROOF = "document-proof";
// Served as the server serves an app. It keeps every key once it is told to.
const PAGE = injectMcpAppDocumentBootstrap(
  `<button>Pick</button><script>
let keep = false;
addEventListener("message", (event) => { if (event.data === "keep") keep = true; });
addEventListener("keydown", (event) => {
  if (!keep) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  parent.postMessage("kept " + event.key, "*");
}, true);
parent.postMessage("ready", "*");
</script>`,
  PROOF,
);

it("gives the focus back from an app that was entered by key, and from no other", async () => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = `data:text/html,${encodeURIComponent(PAGE)}?${HTML_RENDER_FULLSCREEN_PARAM}`;
  const received = vi.fn();
  const link = attachMcpAppDocumentLink(
    frame,
    PROOF,
    (data) => leavesPage(frame, data) || received(data),
    () => {},
  );
  onTestFinished(() => {
    link.dispose();
    frame.remove();
  });
  document.body.append(frame);
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith("ready"));
  const left = vi.fn();
  onTestFinished(() => forgetPage());
  const enter = () => {
    enterPage(frame, (message) => frame.contentWindow!.postMessage(message, "*"), left);
    frame.focus();
  };
  // A click puts the focus there too. Then the app keeps every key.
  frame.contentWindow!.postMessage("keep", "*");
  frame.focus();
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}{F6}");
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith("kept F6"));
  expect(received).toHaveBeenCalledWith("kept Escape");
  expect(left).not.toHaveBeenCalled();

  enter();
  await userEvent.keyboard("{F6}");
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
  enter();
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(2));

  // Out of it again, the keys are its own again.
  received.mockClear();
  await userEvent.keyboard("{F6}");
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith("kept F6"));
  expect(left).toHaveBeenCalledTimes(2);
});
