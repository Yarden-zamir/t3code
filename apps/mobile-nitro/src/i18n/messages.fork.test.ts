import { afterEach, expect, it } from "@effect/vitest";
import { msg } from "gt-i18n";

import "../platform/intlPolyfills.ts";
import { applyLanguage, m } from "./messages.ts";

afterEach(() => applyLanguage("en", []));

it("translates fork texts and upstream texts from their two catalogs", async () => {
  await applyLanguage("de", []);
  expect(m(msg("Cancel"))).toBe("Abbrechen");
  expect(m(msg("Remove service token"))).toBe("Diensttoken entfernen");
});
