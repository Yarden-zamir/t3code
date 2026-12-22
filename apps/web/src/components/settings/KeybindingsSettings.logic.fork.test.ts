import { describe, expect, it } from "vite-plus/test";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";

import {
  buildKeybindingRows,
  defaultWhenForCommand,
  filterKeybindingRows,
  needsFocusLevels,
  parseWhenExpressionDraft,
  validateKeybindingsSearch,
  whenAstToExpression,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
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
