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

  it.each([
    ["enter", "one line", false, "next"],
    ["enter", "one line", true, "foreground"],
    ["mod-enter", "one line", false, null],
    ["mod-enter", "one line", true, "next"],
    ["mod-enter-multiline", "two\nlines", false, null],
  ] as const)(
    "with plain Enter bound to send and next, %s and %j (Ctrl: %s) gives %s",
    (sendShortcut, prompt, ctrlKey, expected) => {
      const keybindings = mergeWithDefaultKeybindings(
        compileResolvedKeybindingsConfig([
          {
            key: "enter",
            command: "composer.sendAndNextThread",
            when: "composerFocus && !draftThreadRoute && !turnRunning",
          },
        ]),
      );
      const event = { ...enter, ctrlKey };
      expect(
        composerSubmissionIntentForKey({ ...input, keybindings, sendShortcut, prompt, event }),
      ).toBe(expected);
    },
  );

  it.each([
    ["working", "empty", true, true, "next"],
    ["working", "text", true, false, "foreground"],
    ["idle", "empty", false, true, "next"],
    ["idle", "text", false, false, "next"],
  ] as const)(
    "with Enter also bound for an empty composer, a %s thread with %s (running: %s, empty: %s) gives %s",
    (_state, _content, isRunning, composerEmpty, expected) => {
      const keybindings = mergeWithDefaultKeybindings(
        compileResolvedKeybindingsConfig([
          {
            key: "enter",
            command: "composer.sendAndNextThread",
            when: "composerFocus && !draftThreadRoute && (!turnRunning || composerEmpty)",
          },
        ]),
      );
      const send = { ...input, keybindings, context: { composerEmpty }, isRunning, event: enter };
      expect(composerSubmissionIntentForKey(send)).toBe(expected);
      expect(composerSubmissionIntentForKey({ ...send, isDraftThread: true })).toBe("foreground");
    },
  );
});
