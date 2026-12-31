import type { EnvironmentTheme } from "@t3tools/contracts/server";
import { readSavedMobileThemes } from "@t3tools/shared/mobileTheme";
import { themeColorToHex } from "@t3tools/shared/themeColors";
import { describe, expect, it } from "vite-plus/test";

import {
  fontOfFamilies,
  ownThemeChanges,
  publishedThemeChanges,
  publishedThemeDefinition,
  type PublishedThemeServer,
  withPublishedThemes,
} from "./publishedThemes.ts";

const theme = (fields: Partial<EnvironmentTheme> = {}): EnvironmentTheme => ({
  id: "harbor",
  name: "Harbor",
  appearance: "light",
  canvas: "#E4E7FF",
  accent: "#5941C7",
  variants: { dark: { canvas: "#101020", text: "#ffffff" } },
  ...fields,
});
const HARBOR = "custom:published:harbor";
const at = (hour: number) => `2026-12-31T${String(hour).padStart(2, "0")}:00:00.000Z`;

type Phone = Parameters<typeof withPublishedThemes>[0];
const phone: Phone = {
  customThemes: [],
  lightThemeId: "t3-code",
  darkThemeId: "t3-code",
  publishedThemes: [],
  followedTheme: null,
  seenDefaultThemes: {},
};
const owned: Phone = { ...phone, lightThemeId: "grove", darkThemeId: "ocean" };
const server = (
  id: string,
  defaultTheme: string,
  setAt: string,
  fields: Partial<PublishedThemeServer> = {},
): PublishedThemeServer => ({
  id,
  enabled: true,
  themes: [theme()],
  defaultTheme,
  defaultThemeSetAt: setAt,
  ...fields,
});
const connecting = (id: string) => server(id, "", "", { enabled: undefined, themes: undefined });
const off = (id: string) => server(id, "harbor", at(1), { enabled: false, themes: undefined });

/** What the servers say now, or the light and dark theme that the owner taps. */
type Step =
  | ReadonlyArray<PublishedThemeServer>
  | { readonly light?: Phone["lightThemeId"]; readonly dark?: Phone["darkThemeId"] };
const isAnswer = (step: Step): step is ReadonlyArray<PublishedThemeServer> => Array.isArray(step);

function run(steps: ReadonlyArray<Step>, start: Phone = phone): Phone {
  return steps.reduce((own, step) => {
    if (!isAnswer(step)) {
      const patch = {
        ...(step.light === undefined ? {} : { lightThemeId: step.light }),
        ...(step.dark === undefined ? {} : { darkThemeId: step.dark }),
      };
      return Object.assign({}, own, ownThemeChanges(patch, withPublishedThemes(own)));
    }
    const next = Object.assign({}, own, publishedThemeChanges(own, step));
    // The same answer again changes nothing, in any order of the servers.
    expect(publishedThemeChanges(next, step)).toBeNull();
    expect(publishedThemeChanges(next, [...step].reverse())).toBeNull();
    return next;
  }, start);
}
const shown = (own: Phone) => {
  const { lightThemeId, darkThemeId } = withPublishedThemes(own);
  return [lightThemeId, darkThemeId];
};
const IRIS = { light: "iris", dark: "iris" } as const;
const STOCK = ["t3-code", "t3-code"];
const both = (id: string) => [id, id];

describe("the shown theme", () => {
  const A = server("a", "harbor", at(2));
  const ember = (id: string, hour: number) => server(id, "ember", at(hour));
  it.each<[string, ReadonlyArray<Step>, ReadonlyArray<string>, Phone?]>([
    ["no server", [[]], STOCK],
    ["publishing off", [[off("a")]], STOCK],
    ["themes without a default", [[server("a", "", "")]], STOCK],
    ["a first default theme", [[A]], both(HARBOR)],
    ["a first default theme over an own theme", [[A]], ["grove", "ocean"], owned],
    ["the next default theme over an own theme", [[A], [ember("a", 3)]], both("ember"), owned],
    ["a built-in default", [[ember("a", 2)]], both("ember")],
    ["stock as the default", [[A], [server("a", "", at(3))]], STOCK],
    ["stock as the default over an own theme", [[A], [server("a", "", at(3))]], STOCK, owned],
    ["a cleared default", [[A], [server("a", "", "")]], both(HARBOR)],
    ["an own choice after it", [[A], IRIS], both("iris")],
    ["an own choice of stock after it", [[A], { light: "t3-code", dark: "t3-code" }, [A]], STOCK],
    ["an own light choice after it", [[A], { light: "iris" }], ["iris", "t3-code"]],
    ["the answer again after the choice", [[A], IRIS, [connecting("a")], [A]], both("iris")],
    ["a newer default after the choice", [[A], IRIS, [ember("a", 4)]], both("ember")],
    ["the same default set again", [[A], IRIS, [server("a", "harbor", at(4))]], both(HARBOR)],
    ["publishing off again", [[A], [ember("a", 3)], [off("a")]], ["grove", "ocean"], owned],
    ["publishing off and on after a choice", [[A], IRIS, [off("a")], [A]], both("iris")],
    ["off while another server connects", [[A], [off("a"), connecting("b")]], STOCK],
    ["a removed server", [[A], [off("b")]], STOCK],
    ["a server that connects", [[A], [connecting("a")]], both(HARBOR)],
    ["the newest of two servers", [[ember("a", 1), server("b", "harbor", at(2))]], both(HARBOR)],
    ["two servers at one time", [[ember("b", 2), A]], both(HARBOR)],
    [
      "a second server later",
      [
        [connecting("a"), ember("b", 3)],
        [A, ember("b", 3)],
      ],
      both("ember"),
    ],
    ["a second server after a choice", [[A], IRIS, [A, ember("b", 9)]], both("iris")],
    // R3: neither default changed after the choice, whatever the order of the answers.
    [
      "a choice, then answers in any order",
      [[A, ember("b", 1)], IRIS, [connecting("a"), ember("b", 1)], [A, ember("b", 1)]],
      both("iris"),
    ],
    // R12: three machines, and the first one removed after a choice.
    [
      "a shared default and an older other one",
      [[ember("a", 1), ember("b", 3), server("c", "grove", at(2))]],
      both("ember"),
    ],
    [
      "one of two sharing machines removed after a choice",
      [[ember("a", 1), ember("b", 3)], IRIS, [ember("b", 3)]],
      both("iris"),
    ],
    [
      "one of two sharing machines removed",
      [[ember("a", 3), ember("b", 1)], [ember("b", 1)]],
      both("ember"),
    ],
    // Machines take a shared default at their own time.
    [
      "a shared default that arrives late",
      [[A, ember("b", 1)], IRIS, [A, server("b", "harbor", at(4))]],
      both("iris"),
    ],
    // R13: the time is only a mark.
    [
      "a clock that was far ahead",
      [[server("a", "harbor", "2036-01-01T00:00:00.000Z")], [ember("a", 2)]],
      both("ember"),
    ],
    [
      "a choice after a clock that was far ahead",
      [[server("a", "harbor", "2036-01-01T00:00:00.000Z")], IRIS, [ember("a", 2)]],
      both("ember"),
    ],
    [
      "a mark that is no time",
      [[server("a", "ember", "zzzz")], [server("a", "grove", at(1))]],
      both("grove"),
    ],
    [
      "a default theme that is not here yet",
      [[server("a", "harbor", at(2), { themes: undefined })]],
      STOCK,
    ],
    [
      "a default theme that comes later",
      [[server("a", "harbor", at(2), { themes: undefined })], [A]],
      both(HARBOR),
    ],
    ["a deleted theme", [[A], [server("a", "harbor", at(2), { themes: [] })]], both(HARBOR)],
  ])("with %s", (_name, steps, themes, start = phone) => {
    const own = run(steps, start);
    expect(shown(own)).toEqual(themes);
    // Only a tap writes the owner's choice.
    const tapped = Object.assign({}, ...steps.filter((step) => !isAnswer(step)));
    expect([own.lightThemeId, own.darkThemeId]).toEqual([
      tapped.light ?? start.lightThemeId,
      tapped.dark ?? start.darkThemeId,
    ]);
  });

  it.each([HARBOR, "custom:mine"] as const)(
    "follows nothing without a palette for %s",
    (themeId) => {
      const own = { ...owned, followedTheme: { server: "a", themeId } };
      expect(shown(own)).toEqual(["grove", "ocean"]);
    },
  );

  it("keeps published themes out of the themes of the owner", () => {
    const own = run([[A]]);
    const mine = { ...publishedThemeDefinition(theme())!, id: "mine" };
    const { customThemes } = withPublishedThemes(own);
    expect(ownThemeChanges({ customThemes: [...customThemes, mine] }, own)).toEqual({
      customThemes: [mine],
    });
  });
});

describe("the stored themes", () => {
  const stored = (own: Phone) => own.publishedThemes.find(({ id }) => id === "published:harbor");
  const next = (themes: ReadonlyArray<EnvironmentTheme>) => [
    server("a", "harbor", at(2), { themes }),
  ];
  const own = run([next([theme({ fonts: { sans: "DM Sans" } })])]);

  it("changes nothing for the same answer", () => {
    expect(publishedThemeChanges(own, next([theme({ fonts: { sans: "DM Sans" } })]))).toBeNull();
  });

  it("keeps the last good palette of each appearance", () => {
    const broken = run(
      [next([theme({ canvas: "#FFF0E0", variants: { dark: { text: "no" } } })])],
      own,
    );
    expect(stored(broken)?.variants).toEqual(stored(own)?.variants);
    expect(stored(broken)?.colors).not.toEqual(stored(own)?.colors);
    // The theme dropped its dark palette on purpose.
    expect(stored(run([next([theme({ variants: undefined })])], own))?.variants).toBeUndefined();
  });

  it("drops a font that the theme no longer names", () => {
    expect(stored(own)?.style).toEqual({ fonts: { sans: "DM Sans" } });
    expect(stored(run([next([theme()])], own))?.style).toBeUndefined();
  });

  it("takes the followed theme from its own server", () => {
    const blue = theme({ canvas: "#D0E0FF", fonts: { sans: "DM Sans" } });
    const both = [server("a", "harbor", at(1)), server("b", "harbor", at(2), { themes: [blue] })];
    expect(stored(run([both]))).toEqual(publishedThemeDefinition(blue));
    expect(stored(run([both, both.slice(0, 1)]))).toEqual(publishedThemeDefinition(theme()));
  });

  it("drops a deleted theme when nobody uses it", () => {
    const other = server("a", "ember", at(3), { themes: [] });
    expect(run([[other]], own).publishedThemes).toEqual([]);
  });
});

describe("publishedThemeDefinition", () => {
  it("survives the preferences file unchanged", () => {
    const definition = publishedThemeDefinition(theme({ colors: { border: "#000" } }));
    expect(readSavedMobileThemes(JSON.parse(JSON.stringify([definition])))).toEqual([definition]);
  });

  it("keeps the exact colors of a readable theme", () => {
    const colors = { text: "#000000", surface: "#FFFFFF", sidebar: "#F1F2FF", border: "#00000022" };
    const definition = publishedThemeDefinition(theme({ colors }))!;
    for (const [role, color] of Object.entries(colors)) {
      expect(themeColorToHex(definition.colors[role as "text"])).toBe(color.toLowerCase());
    }
  });

  it("offers a dark page as a dark theme", () => {
    const dark = publishedThemeDefinition(theme({ canvas: "#101010", variants: undefined }));
    expect(dark?.appearance).toBe("dark");
  });

  it.each([
    ["no color", { text: "nope" }],
    ["names that every object has", { constructor: "#ff0000", toString: "#ff0000" }],
  ])("takes no theme with only %s", (_name, colors) => {
    const { canvas: _canvas, accent: _accent, ...bare } = theme({ variants: undefined });
    expect(publishedThemeDefinition({ ...bare, colors })).toBeNull();
  });

  it("reads only the roles that the app knows", () => {
    const read: string[] = [];
    const colors = new Proxy<Record<string, string>>(
      {
        ...Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`x${i}`, "#fff"])),
        text: "#111",
      },
      { get: (target, key) => (read.push(String(key)), target[String(key)]) },
    );
    expect(publishedThemeDefinition(theme({ colors }))).not.toBeNull();
    expect(read).toEqual(["text"]);
  });
});

it.each([
  ["Bricolage Grotesque", "Bricolage Grotesque"],
  ["\"Nope\", 'dm sans', serif", "DM Sans"],
  ["constructor", undefined],
  ["__proto__, toString", undefined],
  ["", undefined],
  [undefined, undefined],
])("takes from the families %s the font %s", (families, name) => {
  const fonts = [{ name: "Bricolage Grotesque" }, { name: "DM Sans" }];
  expect(fontOfFamilies(families, fonts)?.name).toBe(name);
});
