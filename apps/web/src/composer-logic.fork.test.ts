import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import { composerSendVariantForModifiers, composerSubmissionIntentForKey } from "./composer-logic";

describe("composerSendVariantForModifiers", () => {
  const none = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  const thread = { composerFocus: true, draftThreadRoute: false, turnRunning: false };
  const running = { ...thread, turnRunning: true };
  it.each([
    // The held button shows the command that Enter with the same modifiers runs.
    ["MacIntel", thread, { ctrlKey: true }, null],
    [
      "MacIntel",
      thread,
      { metaKey: true, altKey: true, shiftKey: true },
      "composer.sendAndNextUnread",
    ],
    ["MacIntel", thread, { metaKey: true, altKey: true }, "composer.sendAndNewThread"],
    ["MacIntel", running, { metaKey: true }, "composer.sendAlternate"],
    ["MacIntel", thread, { metaKey: true }, "composer.sendAndNextThread"],
    [
      "Win32",
      thread,
      { ctrlKey: true, altKey: true, shiftKey: true },
      "composer.sendAndNextUnread",
    ],
    ["Win32", running, { ctrlKey: true }, "composer.sendAlternate"],
    ["Win32", running, { metaKey: true }, null],
  ] as const)("on %s in %j with %j", (platform, context, held, expected) => {
    expect(
      composerSendVariantForModifiers({ ...none, ...held }, DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context,
      }),
    ).toBe(expected);
  });

  it("follows a custom Enter binding", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "ctrl+enter", command: "composer.sendAndNextUnread", when: "composerFocus" },
      ]),
    );
    const options = { platform: "MacIntel", context: thread };
    expect(composerSendVariantForModifiers({ ...none, ctrlKey: true }, keybindings, options)).toBe(
      "composer.sendAndNextUnread",
    );
  });
});

describe("composerSubmissionIntentForKey", () => {
  const input = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    context: {},
    platform: "Linux",
    isSoftwareKeyboardOpen: false,
    hasSoftwareKeyboard: false,
    isDraftThread: false,
  };
  const enter = {
    key: "Enter",
    code: "Enter",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };

  it("sends and opens the next unread thread on Mod+Alt+Shift+Enter outside drafts", () => {
    const event = { ...enter, ctrlKey: true, altKey: true, shiftKey: true };
    expect(composerSubmissionIntentForKey({ ...input, event })).toBe("nextUnread");
    expect(composerSubmissionIntentForKey({ ...input, isDraftThread: true, event })).toBe(null);
  });
});
