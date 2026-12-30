import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { goOnWhenSent, tellFailedSend } from "./goOnWhenSent";
import { publishUpNext, type UpNextSnapshot, useUpNextStore, worksInThread } from "./upNextStore";

const ref = (id: string) => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make(id),
});
const show = (routeKey: string) =>
  publishUpNext({
    entries: [],
    waiting: [],
    tabs: "first",
    routeKey,
    route: null,
    open: null,
    isKnown: true,
    threads: new Map(),
    isListed: () => false,
    isInOpenTab: () => true,
    canQueue: () => false,
    pinned: new Set(),
    groupOf: () => "",
    rules: "",
    navigate: () => {},
  } as unknown as UpNextSnapshot);
const notices = () =>
  [...document.querySelectorAll('[data-slot="toast-title"]')].map((title) => title.textContent);

it("goes on as the message leaves, and only from the thread in view", () => {
  const steps: string[] = [];
  const run = (inView: boolean) =>
    goOnWhenSent(
      "env:a",
      () => inView,
      () => steps.push("next"),
      () => steps.push("sent"),
    )();
  run(true);
  run(false);
  expect(steps).toEqual(["sent", "next", "sent"]);
  expect(notices()).toEqual([]);
  tellFailedSend(ref("a"), null);
});

it("counts work in the thread, not a menu or a shortcut that only opens something", () => {
  const root = document.createElement("div");
  using _cleanup = {
    [Symbol.dispose]: () => {
      root.remove();
      useUpNextStore.setState({ snapshot: null });
    },
  };
  root.innerHTML = `
    <div data-chat-column><button id="menu" data-chat-header></button><p id="reply"></p>
      <div id="composer" data-testid="composer-editor"></div>
      <div data-up-next-line><button id="line"></button></div></div>
    <input id="palette" />`;
  document.body.append(root);
  show("env:draft");
  const counts = (id: string, event: KeyboardEvent | PointerEvent) => {
    let counted = false;
    const listen = (seen: Event) => (counted = worksInThread(seen as KeyboardEvent));
    window.addEventListener(event.type, listen, { once: true, capture: true });
    root.querySelector(`#${id}`)!.dispatchEvent(event);
    return counted;
  };
  const key = (name: string, more: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key: name, bubbles: true, ...more });
  const click = () => new PointerEvent("pointerdown", { bubbles: true });
  expect(counts("composer", key("a"))).toBe(true);
  expect(counts("composer", key("v", { metaKey: true }))).toBe(true);
  expect(counts("composer", click())).toBe(true);
  expect(counts("reply", click())).toBe(true);
  expect(counts("composer", key("k", { metaKey: true }))).toBe(false);
  expect(counts("composer", key("Escape"))).toBe(false);
  expect(counts("palette", key("a"))).toBe(false);
  expect(counts("menu", click())).toBe(false);
  expect(counts("line", click())).toBe(false);
});
