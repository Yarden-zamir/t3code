import { publishedThemeDefinition } from "@t3tools/client-runtime/fork/publishedThemes";
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import { flattenThemeColor, themeColorContrastRatio } from "@t3tools/shared/mobileTheme";
import { THEME_COLOR_ROLES } from "@t3tools/shared/themePalettes";
import { describe, expect, it, vi } from "vite-plus/test";

const platform = vi.hoisted(() => ({ OS: "android" }));
/* oxlint-disable t3code/no-mock-soup-in-tests -- the native modules do not load in Node; the subject is the real color math of theme.ts */
vi.mock("nitro-ui-core", () => ({ Platform: platform }));
vi.mock("nitro-ui-renderer", () => ({ Appearance: { getColorScheme: () => "light" } }));
vi.mock("../state/preferences.ts", () => ({ preferencesAtom: {} }));
vi.mock("./materialYou.ts", () => ({}));
/* oxlint-enable t3code/no-mock-soup-in-tests */

const { themeFor } = await import("./theme.ts");

const WHITE = "#ffffff";
const BLACK = "#000000";
const themes: ReadonlyArray<readonly [string, Partial<EnvironmentTheme>]> = [
  [
    "a gray page and a black sidebar",
    { canvas: "#757575", colors: { muted: "#727272", sidebar: BLACK } },
  ],
  [
    "black cards on a white page",
    { colors: { muted: WHITE, toolbarControlHover: BLACK, text: BLACK } },
  ],
  ["a black sidebar and a white page", { colors: { sidebar: BLACK, sidebarForeground: WHITE } }],
  [
    "text in the color of the page",
    { colors: { text: WHITE, textMuted: WHITE, errorForeground: WHITE } },
  ],
  [
    "black surfaces under black text",
    { colors: { surface: BLACK, codeBackground: BLACK, text: BLACK } },
  ],
  ["see-through text and cards", { colors: { text: "#00000022", muted: "#00000088" } }],
  ["no colors at all", { colors: { text: "var(--nope)", canvas: "url(x)" } }],
  ["a gray page", { canvas: "#808080", colors: { text: "#777777" } }],
  ["a dark page and white cards", { canvas: "#101010", colors: { muted: WHITE, sidebar: WHITE } }],
  [
    "dark cards in the color of the page",
    {
      canvas: "#101010",
      colors: {
        muted: "#101010",
        surface: "#101010",
        toolbarControlHover: "#101010",
        secondary: "#101010",
        sidebar: "#303030",
      },
    },
  ],
];

/** Themes with random colors, the same ones on each run. */
function randomThemes(count: number): ReadonlyArray<readonly [string, Partial<EnvironmentTheme>]> {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const color = () =>
    `#${Array.from({ length: 3 }, () =>
      Math.floor(next() * 256)
        .toString(16)
        .padStart(2, "0"),
    ).join("")}`;
  return Array.from({ length: count }, (_, index) => [
    `random colors ${index}`,
    {
      canvas: color(),
      accent: color(),
      colors: Object.fromEntries(
        THEME_COLOR_ROLES.flatMap((role) =>
          role !== "canvas" && next() < 0.6 ? [[role, color()]] : [],
        ),
      ),
    },
  ]);
}

describe("a published theme in Nitro", () => {
  it.each(
    [...themes, ...randomThemes(100)].flatMap(([name, fields]) =>
      ["android", "ios"].map((os) => [os, name, fields] as const),
    ),
  )("keeps text readable on %s with %s", (os, _name, fields) => {
    platform.OS = os;
    const definition = publishedThemeDefinition({
      id: "harbor",
      name: "Harbor",
      appearance: "light",
      canvas: WHITE,
      accent: "#5941C7",
      ...fields,
    })!;
    const t = themeFor(`custom:${definition.id}`, definition.appearance, [definition]);
    const v = t.variables;
    const pairs: ReadonlyArray<readonly [string, string, string]> = [
      ["text on the page", t.foreground, t.screen],
      ["text on a card", t.foreground, t.groupedCard],
      ["text on a sheet", t.foreground, t.sheetSolid],
      ["text on code", t.foreground, t.codeBackground],
      ["muted text on the page", t.muted, t.screen],
      ["muted text on a card", t.muted, t.groupedCard],
      ["third text on the page", t.tertiary, t.screen],
      ["third text on a card", t.tertiary, t.groupedCard],
      ["header", t.headerForeground, t.header],
      ["drawer", t.drawerForeground, t.drawer],
      ["muted text in the drawer", t.drawerForegroundMuted, t.drawer],
      ["selected thread", t.threadSelectedForeground, t.threadSelected],
      ["own message", t.userBubbleForeground, t.userBubble],
      ["primary button", t.primaryForeground, t.primary],
      ["secondary button", t.secondaryButtonForeground, t.secondaryButton],
      ["error on the page", t.danger, t.screen],
      ["error on a card", t.danger, t.groupedCard],
      ["error on its surface", t.danger, t.dangerBackground],
      ["warning on a card", t.warningForeground, t.groupedCard],
      ["warning on its surface", t.warningForeground, t.warningBackground],
      ["code", v["--color-md-code-text"], t.codeBackground],
      ["link", v["--color-md-link"], t.screen],
    ];
    const unreadable = pairs.flatMap(([pair, text, surface]) => {
      const behind = flattenThemeColor(surface, t.screen);
      const ratio = themeColorContrastRatio(flattenThemeColor(text, behind), behind);
      return ratio >= 4.45 ? [] : [`${pair}: ${ratio.toFixed(2)}`];
    });
    expect(unreadable).toEqual([]);
  });
});
