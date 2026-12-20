import {
  redirect,
  type AnyRoute,
  type ParsedLocation,
  type SearchMiddleware,
} from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";

import { validateSettingsScopeSearch, type SettingsScopeSearch } from "./settingsScope";
import { movedSettingsPath } from "./settingsSearch";

export function validateSettingsRouteSearch(raw: Record<string, unknown>) {
  const scope = validateSettingsScopeSearch(raw);
  if (
    typeof raw.environmentId === "string" &&
    raw.environmentId.trim().length > 0 &&
    scope.machine === undefined &&
    scope.project === undefined
  ) {
    return { ...scope, machine: raw.environmentId };
  }
  return scope;
}

const SCOPE_KEYS = [
  "project",
  "machine",
  "checkout",
] as const satisfies readonly (keyof SettingsScopeSearch)[];
const TARGET_INPUT_KEYS = [...SCOPE_KEYS, "environmentId"];

export const retainSettingsScope: SearchMiddleware<SettingsScopeSearch> = ({ search, next }) => {
  const result = next(search);
  if (TARGET_INPUT_KEYS.some((key) => Object.hasOwn(result, key))) return result;
  const previousScope = Object.fromEntries(
    SCOPE_KEYS.filter((key) => search[key] !== undefined).map((key) => [key, search[key]]),
  );
  return { ...previousScope, ...result };
};

const LAST_SETTINGS_PAGE_KEY = "t3code:last-settings-page";
const LastSettingsPage = Schema.NullOr(Schema.String);

/** A bare `/settings` opens the last page this device showed, or General when that page is gone. */
function lastSettingsPageRedirect(settingsRoute: AnyRoute) {
  const saved = readLocalStorageValue(LAST_SETTINGS_PAGE_KEY, null, LastSettingsPage);
  const pages: ReadonlyArray<AnyRoute> = settingsRoute.children ?? [];
  const to = saved !== null && pages.some((page) => page.fullPath === saved) ? saved : null;
  return redirect({ to: to ?? "/settings/general", hash: true, replace: true });
}

export function rememberSettingsPage(pathname: string) {
  writeLocalStorageValue(LAST_SETTINGS_PAGE_KEY, pathname, null, LastSettingsPage);
}

export function redirectSettingsEntry(
  { location, preload = false }: { location: ParsedLocation; preload?: boolean },
  settingsRoute: AnyRoute,
) {
  const pathname = location.pathname.replace(/\/+$/, "");
  if (pathname === "/settings") throw lastSettingsPageRedirect(settingsRoute);
  const moved = movedSettingsPath(pathname, location.hash);
  if (moved) throw redirect({ to: moved, search: true, hash: true, replace: true });
  if (!preload) rememberSettingsPage(pathname);
}
