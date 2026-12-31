import { describe, expect, it } from "vite-plus/test";

import { noteShownScreen, startAttempt } from "./forkAttempt.ts";

const chats = (...keys: ReadonlyArray<string>) => ({
  index: 0,
  routes: [
    { name: "Chats", state: { routes: keys.map((key) => ({ name: "Thread", key })) } },
    { name: "PullRequests" },
  ],
});

describe("startAttempt", () => {
  it("stays wanted while the app starts and its first list mounts", () => {
    const wanted = startAttempt();
    noteShownScreen(undefined);
    noteShownScreen({ index: 0, routes: [{ name: "Chats" }] });
    noteShownScreen(chats("list"));
    expect(wanted()).toBe(true);
  });

  it("ends when the owner opens a screen, also after they come back", () => {
    noteShownScreen(chats("list"));
    const wanted = startAttempt();
    noteShownScreen(chats("list", "a"));
    noteShownScreen(chats("list"));
    expect(wanted()).toBe(false);
  });

  it("ends when the owner changes the tab or a newer attempt starts", () => {
    noteShownScreen(chats("list"));
    const first = startAttempt();
    const second = startAttempt();
    expect([first(), second()]).toEqual([false, true]);
    noteShownScreen({ ...chats("list"), index: 1 });
    expect(second()).toBe(false);
  });
});
