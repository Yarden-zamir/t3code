type Load = () => Promise<{ readonly default: unknown }>;

/**
 * Fork: the texts of fork code. Upstream's catalogs in apps/mobile stay unchanged, so these files
 * hold what they lack. `vp run i18n:generate` in apps/mobile-nitro keeps their keys.
 */
export const FORK_CATALOGS: Readonly<Record<string, Load>> = {
  es: () => import("./forkTranslations/es.json", { with: { type: "json" } }),
  zh: () => import("./forkTranslations/zh.json", { with: { type: "json" } }),
  "pt-BR": () => import("./forkTranslations/pt-BR.json", { with: { type: "json" } }),
  fr: () => import("./forkTranslations/fr.json", { with: { type: "json" } }),
  de: () => import("./forkTranslations/de.json", { with: { type: "json" } }),
  ja: () => import("./forkTranslations/ja.json", { with: { type: "json" } }),
  ko: () => import("./forkTranslations/ko.json", { with: { type: "json" } }),
  pl: () => import("./forkTranslations/pl.json", { with: { type: "json" } }),
  ru: () => import("./forkTranslations/ru.json", { with: { type: "json" } }),
  sv: () => import("./forkTranslations/sv.json", { with: { type: "json" } }),
};

/** Upstream's catalog of a language with the fork's texts added. */
export async function withForkCatalog(locale: string, load: Load): Promise<object> {
  const [upstream, fork] = await Promise.all([load(), FORK_CATALOGS[locale]?.()]);
  return { ...(fork?.default as object), ...(upstream.default as object) };
}
