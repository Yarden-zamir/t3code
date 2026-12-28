import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { expect, it } from "vite-plus/test";

import { matchesNextKey, nextKeyLabel } from "./nextKey";

const context = { sendShortcut: "enter", prompt: "", hasQueue: false } as const;
const press = { key: "Enter", altKey: false, shiftKey: false } as const;

it.each([
  ["Linux x86_64", { ...press, ctrlKey: true, metaKey: false }],
  ["Win32", { ...press, ctrlKey: true, metaKey: false }],
  ["MacIntel", { ...press, ctrlKey: false, metaKey: true }],
])("the default key goes on from an empty composer on %s", (platform, event) => {
  for (const isRunning of [false, true]) {
    const input = { ...context, isRunning, platform };
    expect(matchesNextKey(event, DEFAULT_RESOLVED_KEYBINDINGS, input)).toBe(true);
    expect(nextKeyLabel(DEFAULT_RESOLVED_KEYBINDINGS, input)).not.toBeNull();
  }
});

it("a key for a composer with content works with only a file in it", () => {
  const bindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+enter", command: "composer.sendAndNextThread", when: "!composerEmpty" },
  ]);
  const input = { ...context, isRunning: false, platform: "MacIntel" };
  const event = { ...press, shiftKey: true, ctrlKey: false, metaKey: true };
  expect(matchesNextKey(event, bindings, input)).toBe(false);
  expect(matchesNextKey(event, bindings, { ...input, hasContent: true })).toBe(true);
});

it("Ctrl+Enter sends the queued message on Linux", () => {
  const input = { ...context, isRunning: false, hasQueue: true, platform: "Linux x86_64" };
  const event = { ...press, ctrlKey: true, metaKey: false };
  expect(matchesNextKey(event, DEFAULT_RESOLVED_KEYBINDINGS, input)).toBe(false);
});

it("the key for the next unread thread follows the list too", () => {
  const input = { ...context, isRunning: false, platform: "MacIntel" };
  const event = { key: "Enter", altKey: true, shiftKey: true, ctrlKey: false, metaKey: true };
  expect(matchesNextKey(event, DEFAULT_RESOLVED_KEYBINDINGS, input)).toBe(true);
});
