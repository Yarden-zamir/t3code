import { mSource } from "gt-react";
import { assert, describe, expect, it } from "vite-plus/test";
import { type ResolvedKeybindingsConfig } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  parseKeybindingShortcut,
} from "@t3tools/shared/keybindings";
import { resolveShortcutCommand } from "../../keybindings";
import type { MessageResolver } from "../../i18n/messages";

import {
  buildKeybindingRows,
  buildWhenVariableOptions,
  defaultWhenForCommand,
  filterKeybindingRows,
  keybindingConflictLabels,
  keybindingFromKeyboardEvent,
  needsFocusLevels,
  parseWhenExpressionDraft,
  shortcutToKeybindingInput,
  unknownWhenVariables,
  validateKeybindingsSearch,
  whenAstToExpression,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
  it("finds disabled and never-bound shortcuts by their Unassigned label", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "commandPalette.toggle", key: "mod+k", when: "false" },
        { command: "chat.new", key: "mod+shift+o" },
      ]),
      "Linux x86_64",
    );
    const unassigned = filterKeybindingRows(rows, {
      query: "unassigned",
      platform: "Linux x86_64",
    });
    expect(unassigned.map((row) => row.command)).toContain("commandPalette.toggle");
    expect(unassigned.some((row) => row.binding === null)).toBe(true);
    expect(unassigned.map((row) => row.command)).not.toContain("chat.new");
  });

  it("finds shortcuts with no condition by their Always label", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "commandPalette.toggle", key: "mod+k" },
        { command: "chat.new", key: "mod+shift+o", when: "terminalFocus" },
      ]),
      "Linux x86_64",
    );
    const always = filterKeybindingRows(rows, { query: "always", platform: "Linux x86_64" });
    expect(always.map((row) => row.command)).toContain("commandPalette.toggle");
    expect(always.map((row) => row.command)).not.toContain("chat.new");
    // Fork: approval.alwaysAllow matches by its own name.
    expect(always.filter((row) => row.isUnassigned).map((row) => row.command)).toEqual([
      "approval.alwaysAllow",
    ]);
  });

  it("finds an accented label from an unaccented or decomposed query", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+shift+o" }]),
      "Linux x86_64",
    );
    const french = ((message) =>
      mSource(message) === "Chat: New"
        ? "Créer une discussion"
        : mSource(message)) as MessageResolver;
    for (const query of ["creer", "Cre\u0301er"]) {
      expect(
        filterKeybindingRows(rows, { query, platform: "Linux x86_64" }, french).map(
          (row) => row.command,
        ),
      ).toEqual(["chat.new"]);
    }
  });

  it("captures platform-specific mod shortcuts", () => {
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        "MacIntel",
      ),
    ).toBe("mod+shift+k");
    expect(
      keybindingFromKeyboardEvent(
        { key: "K", code: "KeyK", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        "Win32",
      ),
    ).toBe("mod+shift+k");
  });

  it("captures Insert like the other named keys", () => {
    expect(
      keybindingFromKeyboardEvent(
        {
          key: "Insert",
          code: "Insert",
          metaKey: false,
          ctrlKey: true,
          altKey: false,
          shiftKey: false,
        },
        "Linux x86_64",
        { layoutCharacter: true },
      ),
    ).toBe("mod+insert");
  });

  it("keeps recording after a modifier, a bare dead key or AltGr text input", () => {
    const released = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    const altGraph = { ...released, getModifierState: (key: string) => key === "AltGraph" };
    for (const { platform, ...pressed } of [
      { ...released, key: "Meta", code: "MetaLeft", metaKey: true, platform: "MacIntel" },
      { ...released, key: "Dead", code: "KeyE", platform: "MacIntel" },
      { ...altGraph, key: "Dead", code: "KeyE", ctrlKey: true, altKey: true, platform: "Win32" },
      { ...altGraph, key: "@", code: "KeyQ", ctrlKey: true, altKey: true, platform: "Win32" },
      { ...altGraph, key: "l", code: "KeyL", platform: "Linux" },
    ]) {
      expect(keybindingFromKeyboardEvent(pressed, platform)).toBeNull();
      expect(keybindingFromKeyboardEvent(pressed, platform, { layoutCharacter: true })).toBeNull();
    }
  });

  it.each([["@", "Digit2", "mod+shift+2"]])(
    "captures %s at %s by physical key",
    (key, code, expected) => {
      expect(
        keybindingFromKeyboardEvent(
          {
            key,
            code,
            metaKey: true,
            ctrlKey: false,
            altKey: false,
            shiftKey: true,
          },
          "MacIntel",
        ),
      ).toBe(expected);
    },
  );

  it("records layout punctuation while preserving physical Alt shortcuts; saved bindings still trigger", () => {
    for (const { key, code, metaKey = false, altKey = false, shiftKey, expected, defaultInput } of [
      { key: "#", code: "Backslash", shiftKey: false, expected: "#", defaultInput: "\\" },
      {
        key: "'",
        code: "Backslash",
        shiftKey: true,
        expected: "shift+'",
        defaultInput: "shift+\\",
      },
      {
        key: "¡",
        code: "Digit1",
        altKey: true,
        shiftKey: false,
        expected: "alt+1",
        defaultInput: "alt+1",
      },
      {
        key: "π",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+p",
        defaultInput: "alt+p",
      },
      // Dvorak Option+L and AZERTY Option+A: not the US glyph at its US key.
      {
        key: "¬",
        code: "KeyP",
        altKey: true,
        shiftKey: false,
        expected: "alt+¬",
        defaultInput: "alt+¬",
      },
      {
        key: "æ",
        code: "KeyQ",
        altKey: true,
        shiftKey: false,
        expected: "alt+æ",
        defaultInput: "alt+æ",
      },
      // US Mac Option+E is a dead key; without a layout map only event.code names the letter.
      {
        key: "Dead",
        code: "KeyE",
        metaKey: true,
        altKey: true,
        shiftKey: false,
        expected: "mod+alt+e",
        defaultInput: "mod+alt+e",
      },
      // With Cmd held, Safari reports the dead key's spacing accent instead of "Dead".
      {
        key: "´",
        code: "KeyE",
        metaKey: true,
        altKey: true,
        shiftKey: false,
        expected: "mod+alt+e",
        defaultInput: "mod+alt+e",
      },
    ]) {
      const pressed = {
        key,
        code,
        metaKey,
        ctrlKey: false,
        altKey,
        shiftKey,
        // A macOS browser may report Option as AltGraph.
        getModifierState: (modifier: string) => altKey && modifier === "AltGraph",
      };
      expect(keybindingFromKeyboardEvent(pressed, "MacIntel")).toBe(defaultInput);
      const input = keybindingFromKeyboardEvent(pressed, "MacIntel", { layoutCharacter: true });
      expect(input).toBe(expected);
      assert(input);
      const shortcut = parseKeybindingShortcut(input);
      assert(shortcut);
      expect(
        resolveShortcutCommand(pressed, [{ command: "chat.new", shortcut }], {
          platform: "MacIntel",
        }),
      ).toBe("chat.new");
    }
  });

  it("serializes shortcuts and when expressions for upserts", () => {
    expect(
      shortcutToKeybindingInput({
        key: " ",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe("mod+alt+space");

    expect(
      whenAstToExpression({
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      }),
    ).toBe("editorFocus && !terminalFocus");

    expect(parseWhenExpressionDraft("editorFocus && (!terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "and",
        left: { type: "identifier", name: "editorFocus" },
        right: {
          type: "or",
          left: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
    for (const [expression, condition] of [
      ["previewOpen && !previewFocus", "previewOpen"],
      ["composerFocus && turnRunning && composerEmpty", "composerEmpty"],
    ] as const) {
      const draft = parseWhenExpressionDraft(expression);
      assert(draft.ok);
      expect(unknownWhenVariables(draft.value)).toEqual([]);
      expect(buildWhenVariableOptions()).toContain(condition);
    }
    expect(parseWhenExpressionDraft("editorFocus &&")).toEqual({
      ok: false,
      message: "Use variables with !, &&, ||, and parentheses.",
    });

    expect(parseWhenExpressionDraft("!(terminalFocus || modelPickerOpen)")).toEqual({
      ok: true,
      value: {
        type: "not",
        node: {
          type: "or",
          left: { type: "identifier", name: "terminalFocus" },
          right: { type: "identifier", name: "modelPickerOpen" },
        },
      },
    });
  });

  it("reports conflicting shortcuts that share an active when context", () => {
    const config = [
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.newLocal",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] as const satisfies ResolvedKeybindingsConfig;
    const rows = buildKeybindingRows(config);
    const chatNew = rows.find((row) => row.command === "chat.new");

    expect(chatNew?.conflicts).toEqual(["Chat: New Local"]);
    const disabledRows = buildKeybindingRows([
      config[0],
      { ...config[1], whenAst: { type: "identifier", name: "false" } },
    ]);
    expect(disabledRows.find((row) => row.when === "false")?.previewLabels).toEqual([]);
    expect(disabledRows.flatMap((row) => row.conflicts)).toEqual([]);

    expect(
      keybindingConflictLabels(rows, {
        rowId: chatNew?.id ?? "",
        key: "mod+n",
        when: "",
      }),
    ).toEqual(["Chat: New Local"]);
  });

  it("filters rows by command, by text and by the shortcut as the page shows it", () => {
    const rows = buildKeybindingRows(
      compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+n" },
        { command: "chat.new", key: "mod+shift+o" },
        { command: "terminal.toggle", key: "mod+j" },
      ]),
    );
    const commands = (filter: Parameters<typeof filterKeybindingRows>[1]) =>
      filterKeybindingRows(rows, filter).map((row) => `${row.command} ${row.key}`);

    expect(commands({ query: "", command: "chat.new" })).toEqual([
      "chat.new mod+n",
      "chat.new mod+shift+o",
    ]);
    expect(commands({ query: "shift", command: "chat.new" })).toEqual(["chat.new mod+shift+o"]);
    expect(commands({ query: "terminal", command: "chat.new" })).toEqual([]);
    expect(commands({ query: "\u2318J", platform: "MacIntel" })).toEqual(["terminal.toggle mod+j"]);
    expect(commands({ query: "ctrl+j", platform: "Win32" })).toEqual(["terminal.toggle mod+j"]);
  });

  it("keeps only a known command from the page address", () => {
    expect(validateKeybindingsSearch({ command: "thread.rename" })).toEqual({
      command: "thread.rename",
    });
    expect(validateKeybindingsSearch({ command: "script.build.run" })).toEqual({
      command: "script.build.run",
    });
    expect(validateKeybindingsSearch({ command: "thread.unknown" })).toEqual({});
    expect(validateKeybindingsSearch({ command: 3 })).toEqual({});
    expect(validateKeybindingsSearch({ command: "thread.rename", add: true })).toEqual({
      command: "thread.rename",
      add: true,
    });
    expect(validateKeybindingsSearch({ add: true })).toEqual({});
  });

  it("starts a new binding with the condition of the default binding", () => {
    expect(whenAstToExpression(defaultWhenForCommand("thread.pin"))).toBe("!terminalFocus");
    expect(defaultWhenForCommand("composer.cycleHost")).toBeUndefined();
  });

  it("marks a condition that only a focus level can make true", () => {
    const when = (expression: string) => {
      const parsed = parseWhenExpressionDraft(expression);
      if (!parsed.ok) throw new Error(parsed.message);
      return parsed.value;
    };
    expect(needsFocusLevels(when("sidebarFocus || timelineFocus"))).toBe(true);
    expect(needsFocusLevels(when("sidebarFocus && !terminalFocus"))).toBe(true);
    expect(needsFocusLevels(when("sidebarFocus || terminalFocus"))).toBe(false);
    expect(needsFocusLevels(when("!sidebarFocus"))).toBe(false);
    expect(needsFocusLevels(when("terminalFocus"))).toBe(false);
    expect(needsFocusLevels(undefined)).toBe(false);
  });
});
