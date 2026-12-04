import { initializeGT } from "gt-react";

let initialized = false;

function ensureExtensionI18n(): void {
  if (initialized) return;
  initialized = true;
  initializeGT({
    defaultLocale: "en",
    locales: ["en"],
    loadTranslations: async () => ({}),
  });
}

ensureExtensionI18n();
