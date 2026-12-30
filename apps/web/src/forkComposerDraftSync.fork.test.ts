import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "./lib/storage";

const threadRef = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread"));
const key = scopedThreadKey(threadRef);

describe("a draft that is open in two windows", () => {
  let storage: ReturnType<typeof createMemoryStorage>;
  let windows: { readonly target: EventTarget; readonly name: string }[];

  beforeEach(() => {
    storage = createMemoryStorage();
    windows = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** A window has its own memory and events. The shared storage tells every other window. */
  const open = async (name: string) => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    vi.stubGlobal("localStorage", {
      ...storage,
      setItem: (item: string, newValue: string) => {
        const oldValue = storage.getItem(item);
        storage.setItem(item, newValue);
        for (const other of windows) {
          if (other.name === name) continue;
          const event = Object.assign(new Event("storage"), { key: item, oldValue, newValue });
          other.target.dispatchEvent(event);
        }
      },
    });
    vi.resetModules();
    const drafts = await import("./composerDraftStore");
    const { startComposerDraftSync } = await import("./forkComposerDraftSync");
    startComposerDraftSync();
    windows.push({ target, name });
    const store = drafts.useComposerDraftStore;
    return {
      type: async (text: string) => {
        store.getState().setPrompt(threadRef, text);
        await vi.advanceTimersByTimeAsync(300);
      },
      clear: async () => {
        store.getState().clearComposerContent(threadRef);
        await vi.advanceTimersByTimeAsync(300);
      },
      text: () => store.getState().draftsByThreadKey[key]?.prompt ?? "",
      isUnsent: () => drafts.useUnsentDraftKeysStore.getState().keys.has(key),
    };
  };
  const saved = () => {
    const drafts = JSON.parse(storage.getItem("t3code:composer-drafts:v1") as string);
    return drafts.state.draftsByThreadKey[key]?.prompt ?? "";
  };

  it("leaves both windows when one sends or discards it", async () => {
    const first = await open("first");
    await first.type("hello");
    const second = await open("second");
    expect(second.isUnsent()).toBe(true);
    await second.clear();
    expect([first.text(), first.isUnsent(), saved()]).toEqual(["", false, ""]);
  });

  it("leaves a window that only loaded it, also when the other one changed it first", async () => {
    await (await open("before")).type("hello");
    const first = await open("first");
    const second = await open("second");
    await second.type("hello world");
    await second.clear();
    expect([first.text(), first.isUnsent()]).toEqual(["", false]);
  });

  it("keeps the text that the user typed in the other window, here and in storage", async () => {
    await (await open("before")).type("hello");
    const first = await open("first");
    const second = await open("second");
    await first.type("hello, and more");
    // This window still has the old text, and sends that.
    await second.clear();
    expect([first.text(), first.isUnsent(), saved()]).toEqual([
      "hello, and more",
      true,
      "hello, and more",
    ]);
    // A new message there does not touch it either.
    await second.type("next message");
    await second.clear();
    expect([first.text(), first.isUnsent()]).toEqual(["hello, and more", true]);
  });

  it("keeps a text that is not saved yet", async () => {
    await (await open("before")).type("hello");
    const first = await open("first");
    const second = await open("second");
    void first.type("hello, still typing");
    await second.clear();
    await vi.advanceTimersByTimeAsync(300);
    expect([first.text(), saved()]).toEqual(["hello, still typing", "hello, still typing"]);
  });
});
