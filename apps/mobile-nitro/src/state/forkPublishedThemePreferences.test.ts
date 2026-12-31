import { publishedThemeDefinition } from "@t3tools/client-runtime/fork/publishedThemes";
import { expect, it } from "vite-plus/test";

import { decodePublishedThemePreferences } from "./forkPublishedThemePreferences.ts";

const harbor = publishedThemeDefinition({
  id: "harbor",
  name: "Harbor",
  appearance: "light",
  canvas: "#E4E7FF",
  accent: "#5941C7",
  fonts: { sans: "constructor" },
})!;
const saved = {
  publishedThemes: [harbor],
  followedTheme: { server: "a", themeId: "custom:published:harbor" },
  seenDefaultThemes: { a: { themeId: "custom:published:harbor", mark: "not-a-date" } },
};
const nothing = { publishedThemes: [], followedTheme: null, seenDefaultThemes: {} };

it.each([
  ["what it wrote", saved, saved],
  ["a file without it", {}, nothing],
  [
    "damaged values",
    { publishedThemes: "x", followedTheme: { themeId: 1 }, seenDefaultThemes: { a: 5 } },
    nothing,
  ],
  [
    "a damaged font",
    { publishedThemes: [null, { ...harbor, style: { fonts: 3 } }] },
    { ...nothing, publishedThemes: [{ ...harbor, style: undefined }] },
  ],
])("reads %s", (_name, file, expected) => {
  expect(decodePublishedThemePreferences(JSON.parse(JSON.stringify(file)))).toEqual(expected);
});
