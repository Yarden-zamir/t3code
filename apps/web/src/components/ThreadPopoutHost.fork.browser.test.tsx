import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { useEffect } from "react";
import { expect, it, onTestFinished } from "vite-plus/test";

import { act, render } from "../../test/render";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { useOwnerWindow } from "../lib/ownerWindow";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { setFocusLevelsEnabled } from "./focusLevels/focusLevels";
import {
  registerFocusLevelCommands,
  useFocusLevelShortcuts,
} from "./focusLevels/useFocusLevelShortcuts";
import { ThreadPopoutHost } from "./ThreadPopoutHost";

const heard: string[] = [];
/** Listens as `useChatShortcuts` does, which sends a letter to the composer. */
function FakeChat() {
  const view = useOwnerWindow();
  useEffect(() => {
    const type = (event: KeyboardEvent) => void (event.defaultPrevented || heard.push(event.key));
    view.addEventListener("keydown", type, true);
    return () => view.removeEventListener("keydown", type, true);
  }, [view]);
  return <div data-assistant-citation-viewport="true" />;
}

function App() {
  useFocusLevelShortcuts();
  return <ThreadPopoutHost />;
}

it("runs the letter keys of a pop-out's chat before the chat types them into the composer", async () => {
  heard.length = 0;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, keyboardFocusLevels: true });
  onTestFinished(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    setFocusLevelsEnabled(false);
  });
  onTestFinished(
    registerFocusLevelCommands({
      "timeline.scrollToUnread": () => true,
      "timeline.pinMessage": () => true,
      "timeline.copyMessageLink": () => true,
    }),
  );
  const frame = document.createElement("iframe");
  document.body.append(frame);
  onTestFinished(() => frame.remove());
  const view = frame.contentWindow! as Window & typeof globalThis;
  const chat = view.document.body.appendChild(view.document.createElement("div"));
  const threadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("popped"),
  };
  await using _screen = await render(<App />, { router: "/" });
  await act(() =>
    useThreadPopoutStore.setState({
      popouts: [
        { key: "popped", threadRef, ChatView: FakeChat, window: view, chat, popups: chat },
      ] as never,
    }),
  );
  onTestFinished(() => useThreadPopoutStore.setState({ popouts: [] }));

  const viewport = view.document.querySelector("[data-assistant-citation-viewport]")!;
  for (const key of ["u", "p", "l", "x"]) {
    viewport.dispatchEvent(
      new view.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  }
  expect(heard).toEqual(["x"]);
});
