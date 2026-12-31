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
  lightThemeId: "grove",
  darkThemeId: "ocean",
  publishedThemes: [],
  followedTheme: null,
  ownThemeChosenAt: {},
};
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

/** One step: what the servers say now, or what the owner taps at an hour. */
type Step =
  | ReadonlyArray<PublishedThemeServer>
  | {
      readonly at: number;
      readonly light?: Phone["lightThemeId"];
      readonly dark?: Phone["darkThemeId"];
    };

const isAnswer = (step: Step): step is ReadonlyArray<PublishedThemeServer> => Array.isArray(step);

function run(steps: ReadonlyArray<Step>, start: Phone = phone): Phone {
  return steps.reduce((own, step) => {
    if (!isAnswer(step)) {
      const patch = {
        ...(step.light === undefined ? {} : { lightThemeId: step.light }),
        ...(step.dark === undefined ? {} : { darkThemeId: step.dark }),
      };
      return Object.assign({}, own, ownThemeChanges(patch, withPublishedThemes(own), at(step.at)));
    }
    return Object.assign({}, own, publishedThemeChanges(own, step));
  }, start);
}
const shown = (own: Phone) => {
  const { lightThemeId, darkThemeId } = withPublishedThemes(own);
  return [lightThemeId, darkThemeId];
};

describe("the shown theme", () => {
  const A = server("a", "harbor", at(2));
  it.each<[string, ReadonlyArray<Step>, string, string]>([
    ["no server", [[]], "grove", "ocean"],
    ["publishing off", [[off("a")]], "grove", "ocean"],
    ["themes without a default", [[server("a", "", "")]], "grove", "ocean"],
    ["a default theme", [[A]], HARBOR, HARBOR],
    ["a built-in default", [[server("a", "ember", at(2))]], "ember", "ember"],
    ["stock as the default", [[A], [server("a", "", at(3))]], "t3-code", "t3-code"],
    ["a cleared default", [[A], [server("a", "", "")]], HARBOR, HARBOR],
    ["an own light choice after it", [[A], { at: 3, light: "iris" }], "iris", HARBOR],
    ["the same choice before it", [{ at: 1, light: "iris" }, [A]], HARBOR, HARBOR],
    [
      "a newer default after the choice",
      [[A], { at: 3, light: "iris" }, [server("a", "ember", at(4))]],
      "ember",
      "ember",
    ],
    [
      "the same default set again",
      [[A], { at: 3, light: "iris" }, [server("a", "harbor", at(4))]],
      HARBOR,
      HARBOR,
    ],
    ["a phone clock that is behind", [[A], { at: 1, light: "iris" }], "iris", HARBOR],
    ["publishing off again", [[server("a", "ember", at(2))], [off("a")]], "grove", "ocean"],
    [
      "off after a chain of defaults",
      [[A], [server("a", "ember", at(3))], [off("a")]],
      "grove",
      "ocean",
    ],
    ["off while another server connects", [[A], [off("a"), connecting("b")]], "grove", "ocean"],
    ["a removed server", [[A], [off("b")]], "grove", "ocean"],
    ["a server that connects", [[A], [connecting("a")]], HARBOR, HARBOR],
    [
      "the newest of two servers",
      [[server("a", "ember", at(1)), server("b", "harbor", at(2))]],
      HARBOR,
      HARBOR,
    ],
    [
      "an older server that answers late",
      [
        [connecting("a"), server("b", "ember", at(3))],
        [A, server("b", "ember", at(3))],
      ],
      "ember",
      "ember",
    ],
    // R3: neither default changed after the choice, whatever the order of the answers.
    [
      "a choice, then answers in any order",
      [
        [A, server("b", "ember", at(1))],
        { at: 3, light: "iris", dark: "iris" },
        [connecting("a"), server("b", "ember", at(1))],
        [A, server("b", "ember", at(1))],
      ],
      "iris",
      "iris",
    ],
    // Machines take a shared default at their own time.
    [
      "a shared default that arrives late",
      [[A], { at: 3, light: "iris" }, [A, server("b", "harbor", at(4))]],
      "iris",
      HARBOR,
    ],
    [
      "a default theme that is not here yet",
      [[server("a", "harbor", at(2), { themes: undefined })]],
      "grove",
      "ocean",
    ],
    ["a deleted theme", [[A], [server("a", "harbor", at(2), { themes: [] })]], HARBOR, HARBOR],
    ["no valid time", [[server("a", "ember", "zzzz")]], "ember", "ember"],
  ])("with %s", (_name, steps, light, dark) => {
    const own = run(steps);
    expect(shown(own)).toEqual([light, dark]);
    // Only a tap writes the owner's choice.
    const taps = steps.flatMap((step) => (isAnswer(step) ? [] : [step]));
    expect([own.lightThemeId, own.darkThemeId]).toEqual([
      taps.at(-1)?.light ?? "grove",
      taps.at(-1)?.dark ?? "ocean",
    ]);
  });

  it("keeps published themes out of the themes of the owner", () => {
    const own = run([[A]]);
    const mine = { ...publishedThemeDefinition(theme())!, id: "mine" };
    const { customThemes } = withPublishedThemes(own);
    const saved = ownThemeChanges({ customThemes: [...customThemes, mine] }, own, at(3));
    expect(saved.customThemes).toEqual([mine]);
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
