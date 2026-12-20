import { describe, expect, it } from "vite-plus/test";
import { parseThemeColor } from "@t3tools/shared/themeColors";

import { CONTEXT_CHIP_ACCENTS, contextChipColorVariable } from "./lib/contextChipAccents";
import { contextChipVariables, getStandardThemeColors, themeColorToHex } from "./themePalette";

function contrastRatio(first: string, second: string): number {
  const luminance = (value: string) => {
    const hex = themeColorToHex(value)!.slice(1, 7);
    return [0, 1, 2]
      .map((channel) => Number.parseInt(hex.slice(channel * 2, channel * 2 + 2), 16) / 255)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  };
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("context chip colors", () => {
  it.each([
    ["an opposite-shade bubble", "light", "#1b4ed8"],
    ["a mid-tone bubble only white can reach", "dark", "#6c5ce7"],
  ] as const)("leaves %s out of the shared solve", (_name, appearance, messageSurface) => {
    const colors = {
      ...getStandardThemeColors(appearance),
      messageSurface,
      messageForeground: "#ffffff",
    };
    const variables = contextChipVariables(colors);
    expect(variables["--context-chip-message"]).toBe("#ffffff");
    for (const kind of Object.keys(CONTEXT_CHIP_ACCENTS) as Array<
      keyof typeof CONTEXT_CHIP_ACCENTS
    >) {
      expect(
        contrastRatio(variables[contextChipColorVariable(kind)]!, colors.canvas),
      ).toBeGreaterThanOrEqual(5);
    }
    expect(parseThemeColor(variables[contextChipColorVariable("file")])!.color.C).toBeGreaterThan(
      0.08,
    );
  });
});
