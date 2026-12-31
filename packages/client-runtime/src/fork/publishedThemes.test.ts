import type { EnvironmentTheme } from "@t3tools/contracts/server";
import {
  flattenThemeColor,
  getMobileThemeVariables,
  readSavedMobileThemes,
  themeColorContrastRatio,
} from "@t3tools/shared/mobileTheme";
import { describe, expect, it } from "vite-plus/test";

import {
  publishedThemeDefinition,
  publishedThemesPatch,
  type PublishedThemePreferences,
  type PublishedThemeServer,
} from "./publishedThemes.ts";

const theme = (fields: Partial<EnvironmentTheme> = {}): EnvironmentTheme => ({
  id: "harbor",
  name: "Harbor",
  appearance: "light",
  canvas: "#E4E7FF",
  accent: "#5941C7",
  ...fields,
});
const ID = "custom:published:harbor";

const own: PublishedThemePreferences = {
  customThemes: [],
  lightThemeId: "grove",
  darkThemeId: "ocean",
  publishedThemeFonts: {},
  publishedThemeFollowed: "",
  publishedThemeReplaced: {},
};
const server = (fields: Partial<PublishedThemeServer> = {}): PublishedThemeServer => ({
  enabled: true,
  themes: [theme()],
  defaultTheme: "",
  ...fields,
});
const apply = (
  before: PublishedThemePreferences,
  ...servers: ReadonlyArray<PublishedThemeServer | null>
) => ({ ...before, ...publishedThemesPatch(before, servers) });

describe("publishedThemeDefinition", () => {
  it("survives the preferences file unchanged", () => {
    const definition = publishedThemeDefinition(
      theme({
        colors: { border: "#000", text: "hsl(0 0% 5%)" },
        variants: { dark: { text: "#fff" } },
      }),
    );
    expect(definition).not.toBeNull();
    expect(readSavedMobileThemes(JSON.parse(JSON.stringify([definition])))).toEqual([definition]);
  });

  it.each([
    ["text in the color of the page", { colors: { text: "#E4E7FF", textMuted: "#E4E7FF" } }],
    ["a light page and dark cards", { colors: { canvas: "#ffffff", surface: "#000000" } }],
    ["values that are no colors", { colors: { text: "var(--nope)", canvas: "url(x)" } }],
    ["a dark page in a light theme", { canvas: "#101010" }],
    ["see-through text", { colors: { text: "#00000022" } }],
  ])("keeps text readable with %s", (_name, fields) => {
    const definition = publishedThemeDefinition(theme(fields))!;
    const appearance = definition.appearance;
    const v = getMobileThemeVariables("custom:published:harbor", appearance, [definition]);
    const screen = v["--color-screen"];
    for (const [text, surface] of [
      ["--color-foreground", "--color-screen"],
      ["--color-foreground", "--color-grouped-card"],
      ["--color-foreground-muted", "--color-screen"],
      ["--color-drawer-foreground", "--color-drawer"],
      ["--color-user-bubble-foreground", "--color-user-bubble"],
      ["--color-primary-foreground", "--color-primary"],
      ["--color-danger-foreground", "--color-screen"],
    ] as const) {
      const behind = flattenThemeColor(v[surface], screen);
      expect(
        themeColorContrastRatio(flattenThemeColor(v[text], behind), behind),
        `${text} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.4);
    }
  });

  it("offers a dark page as a dark theme", () => {
    expect(publishedThemeDefinition(theme({ canvas: "#101010" }))?.appearance).toBe("dark");
  });

  it("takes no theme without colors", () => {
    const { canvas: _canvas, accent: _accent, ...bare } = theme();
    expect(publishedThemeDefinition(bare)).toBeNull();
    expect(publishedThemeDefinition({ ...bare, colors: { text: "nope" } })).toBeNull();
  });
});

describe("publishedThemesPatch", () => {
  it("does nothing while the setting is off or unknown", () => {
    expect(publishedThemesPatch(own, [server({ enabled: false })])).toBeNull();
    expect(publishedThemesPatch(own, [null])).toBeNull();
    expect(publishedThemesPatch(own, [])).toBeNull();
  });

  it("offers the themes without choosing one, then has nothing more to do", () => {
    const offered = apply(own, server({ themes: [theme({ fonts: { sans: "DM Sans" } })] }));
    expect(offered.customThemes.map(({ label }) => label)).toEqual(["Harbor"]);
    expect(offered.publishedThemeFonts).toEqual({ "published:harbor": "DM Sans" });
    expect(offered.lightThemeId).toBe("grove");
    expect(
      publishedThemesPatch(offered, [server({ themes: [theme({ fonts: { sans: "DM Sans" } })] })]),
    ).toBeNull();
  });

  it("follows a new default theme once, for the appearances that it has", () => {
    const followed = apply(own, server({ defaultTheme: "harbor" }));
    expect([followed.lightThemeId, followed.darkThemeId]).toEqual([ID, "ocean"]);
    const chosen = { ...followed, lightThemeId: "iris" as const };
    expect(publishedThemesPatch(chosen, [server({ defaultTheme: "harbor" })])).toBeNull();
    expect(apply(chosen, server({ defaultTheme: "ember" }))).toMatchObject({
      lightThemeId: "ember",
      darkThemeId: "ember",
    });
  });

  it("waits for a default theme that did not arrive yet", () => {
    const waiting = apply(own, server({ themes: undefined, defaultTheme: "harbor" }));
    expect(waiting).toEqual(own);
    expect(apply(waiting, server({ defaultTheme: "harbor" })).lightThemeId).toBe(ID);
  });

  it("keeps the last good theme when it disappears, breaks or its machine is offline", () => {
    const followed = apply(own, server({ defaultTheme: "harbor" }));
    for (const themes of [[], undefined, [theme({ canvas: "#zzz", accent: undefined })]]) {
      expect(
        publishedThemesPatch(followed, [server({ themes, defaultTheme: "harbor" })]),
      ).toBeNull();
    }
    // It leaves the list after the user chose another one.
    const chosen = { ...followed, lightThemeId: "iris" as const };
    expect(apply(chosen, server({ themes: [], defaultTheme: "harbor" })).customThemes).toEqual([]);
  });

  it("takes a new version of the theme in use", () => {
    const followed = apply(own, server({ defaultTheme: "harbor" }));
    const next = apply(
      followed,
      server({ themes: [theme({ canvas: "#FFF0E0" })], defaultTheme: "harbor" }),
    );
    expect(next.lightThemeId).toBe(ID);
    expect(next.customThemes[0]?.colors.canvas).not.toBe(followed.customThemes[0]?.colors.canvas);
  });

  it("gives the user their own theme back when the setting goes off", () => {
    const mine = publishedThemeDefinition(theme())!;
    const before = { ...own, customThemes: [{ ...mine, id: "mine" }] };
    const followed = apply(before, server({ defaultTheme: "harbor" }));
    // One machine that did not answer yet can still have it on.
    expect(publishedThemesPatch(followed, [server({ enabled: false }), null])).toBeNull();
    expect(apply(followed, server({ enabled: false }))).toEqual(before);
  });
});
