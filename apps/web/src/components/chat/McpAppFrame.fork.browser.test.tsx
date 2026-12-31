import { injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { LEAVE_PAGE_EVENT, leavesPage } from "../focusLevels/reading/cursorSelection";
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
}, true);
parent.postMessage("ready", "*");
</script>`,
  PROOF,
);

it("gives the focus back on an Escape that the app leaves alone, and always on Shift+Escape", async () => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = `data:text/html,${encodeURIComponent(PAGE)}`;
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
  frame.addEventListener(LEAVE_PAGE_EVENT, left);
  frame.focus();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
  frame.contentWindow!.postMessage("keep", "*");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(2));
  expect(received).toHaveBeenCalledTimes(1);
});
