import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

// Loaded once here, so that a window below only evaluates it again.
import "./forkComposerDraftSync";
import { createMemoryStorage } from "./lib/storage";

const STORAGE_KEY = "t3code:composer-drafts:v1";
const refOf = (id: string) => scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(id));
const keyOf = (id: string) => scopedThreadKey(refOf(id));

const storage = createMemoryStorage();
const windows = new Map<string, EventTarget>();
type OpenWindow = Awaited<ReturnType<typeof open>>;
let first: OpenWindow;
let second: OpenWindow;

/** A window has its own memory and events. The shared storage tells every other window. */
async function open(name: string) {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  vi.stubGlobal("localStorage", {
    ...storage,
    setItem: (key: string, newValue: string) => {
      const oldValue = storage.getItem(key);
      storage.setItem(key, newValue);
      for (const [other, events] of windows)
        if (other !== name)
          events.dispatchEvent(Object.assign(new Event("storage"), { key, oldValue, newValue }));
    },
  });
  vi.resetModules();
  const drafts = await import("./composerDraftStore");
  const { startComposerDraftSync } = await import("./forkComposerDraftSync");
  startComposerDraftSync();
  windows.set(name, target);
  const store = drafts.useComposerDraftStore;
  const save = () => vi.advanceTimersByTimeAsync(300);
  return {
    type: async (id: string, text: string) => {
      store.getState().setPrompt(refOf(id), text);
      await save();
    },
    /** What a send and a discard do to the draft. */
    clear: async (id: string) => {
      store.getState().clearComposerContent(refOf(id));
      await save();
    },
    text: (id: string) => store.getState().draftsByThreadKey[keyOf(id)]?.prompt ?? "",
    isUnsent: (id: string) => drafts.useUnsentDraftKeysStore.getState().keys.has(keyOf(id)),
  };
}

const saved = (id: string) =>
  JSON.parse(storage.getItem(STORAGE_KEY) as string).state.draftsByThreadKey[keyOf(id)]?.prompt ??
  "";

// Loading the store for each window takes most of the time, so the tests share both windows.
beforeAll(async () => {
  const loaded = ["changed there", "typed here", "not saved yet"].map((id) => [
    keyOf(id),
    { prompt: "hello", attachments: [] },
  ]);
  storage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 9,
      state: {
        draftsByThreadKey: Object.fromEntries(loaded),
        draftThreadsByThreadKey: {},
        logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      },
    }),
  );
  first = await open("first");
});
beforeAll(async () => {
  second = await open("second");
});
beforeEach(() => {
  vi.useFakeTimers();
  return () => void vi.useRealTimers();
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("leaves a window that only loaded it, also when the other one changed it first", async () => {
  const id = "changed there";
  expect(first.isUnsent(id)).toBe(true);
  await second.type(id, "hello world");
  expect(first.isUnsent(id)).toBe(true);
  await second.clear(id);
  expect([first.text(id), first.isUnsent(id), saved(id)]).toEqual(["", false, ""]);
});

it("keeps the text that the user typed in the other window, here and in storage", async () => {
  const id = "typed here";
  await first.type(id, "hello, and more");
  // The second window still has the old text, and sends that.
  await second.clear(id);
  expect([first.text(id), first.isUnsent(id), saved(id)]).toEqual([
    "hello, and more",
    true,
    "hello, and more",
  ]);
  // A new message there does not touch it either.
  await second.type(id, "next message");
  await second.clear(id);
  expect([first.text(id), first.isUnsent(id)]).toEqual(["hello, and more", true]);
});

it("keeps a text that is not saved yet", async () => {
  const id = "not saved yet";
  void first.type(id, "hello, still typing");
  await second.clear(id);
  await vi.advanceTimersByTimeAsync(300);
  expect([first.text(id), saved(id)]).toEqual(["hello, still typing", "hello, still typing"]);
});
