import * as NodeEvents from "node:events";
import type { WebContents } from "electron";
import { expect, it } from "vite-plus/test";

import { listenForPageLeave } from "./ForkLeaveInlinePage.ts";

/** Only the events and `send` are used. */
const contents = (fake: unknown) => fake as WebContents;

it("listens for the leave keys only while a page is entered", () => {
  const sent: unknown[] = [];
  const app = Object.assign(new NodeEvents.EventEmitter(), {
    send: (...message: unknown[]) => void sent.push(message),
    isDestroyed: () => false,
  });
  const popout = new NodeEvents.EventEmitter();
  const press = (key: string, shift = false) =>
    popout.emit("before-input-event", {}, { type: "keyDown", key, shift, isAutoRepeat: false });
  const enter = () => listenForPageLeave(contents(app), contents(popout));
  const listeners = () => [
    popout.listenerCount("before-input-event"),
    app.listenerCount("did-navigate"),
  ];

  press("F6");
  enter();
  press("Escape");
  expect(sent).toEqual([]);
  press("Escape", true);
  press("F6");
  const leave = ["desktop:menu-action", "leave-inline-page"];
  expect(sent).toEqual([leave, leave]);
  listenForPageLeave(contents(app), undefined);
  expect(listeners()).toEqual([0, 0]);
  enter();
  // The app loads again, and knows of no page.
  app.emit("did-navigate");
  expect(listeners()).toEqual([0, 0]);
});
