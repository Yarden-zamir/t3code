import { afterEach, expect, it } from "@effect/vitest";
import { msg } from "gt-i18n";

import "../platform/intlPolyfills.ts";
import { FORK_CATALOGS } from "./forkCatalogs.ts";
import { applyLanguage, DEFAULT_LOCALE, m, SUPPORTED_LOCALES } from "./messages.ts";

afterEach(() => applyLanguage("en", []));

it("translates fork texts and upstream texts from their two catalogs", async () => {
  await applyLanguage("de", []);
  expect(m(msg("Cancel"))).toBe("Abbrechen");
  expect(m(msg("Remove service token"))).toBe("Diensttoken entfernen");
});

it("has the fork's texts for every language that upstream configures", () => {
  const configured = SUPPORTED_LOCALES.filter((locale) => locale !== DEFAULT_LOCALE);
  expect(Object.keys(FORK_CATALOGS).toSorted()).toEqual(configured.toSorted());
});
