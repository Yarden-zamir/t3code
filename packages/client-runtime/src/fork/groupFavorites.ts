/**
 * Fork: the favorite models of a picker that lists a group of accounts once. A favorite of one
 * account is one of its group, whichever account the picker lists. The functions stand in for
 * those of `@t3tools/shared/serverSettings` with the same names.
 */
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { accountGroupOf } from "@t3tools/shared/forkAccounts";
import * as Shared from "@t3tools/shared/serverSettings";

export {
  modelPreferencesMigrationPatch,
  resolveModelFavoriteSlug,
} from "@t3tools/shared/serverSettings";

type Settings = Parameters<typeof Shared.resolveModelPreferences>[0] &
  Partial<Pick<ServerSettings, "instanceRollover" | "providerInstances">>;
type Preferences = ReturnType<typeof Shared.resolveModelPreferences>;
type Favorites = Preferences["favorites"];
type Changes = ReturnType<typeof Shared.modelFavoriteChanges>;

const accountsLike = (settings: Settings | undefined, id: ProviderInstanceId) => {
  const { instanceRollover, providerInstances } = settings ?? {};
  return instanceRollover === undefined || providerInstances === undefined
    ? [id]
    : (accountGroupOf({ instanceRollover, providerInstances }, id)?.instanceIds ?? [id]);
};

/** The settings that a list of favorites came from, for the change that a star makes. */
const settingsOf = new WeakMap<Favorites, Settings>();
/** The same saved list and groups give the same list, so what depends on it stays cached. */
const expanded = new WeakMap<
  Favorites,
  { readonly groups: Settings["instanceRollover"]; readonly favorites: Favorites }
>();

export function resolveModelPreferences(
  settings: Settings,
  legacy?: Parameters<typeof Shared.resolveModelPreferences>[1],
): Preferences {
  const preferences = Shared.resolveModelPreferences(settings, legacy);
  if (!settings.instanceRollover?.groups.length) return preferences;
  const cached = expanded.get(preferences.favorites);
  if (cached !== undefined && cached.groups === settings.instanceRollover) {
    return { ...preferences, favorites: cached.favorites };
  }
  const seen = new Set<string>();
  const favorites = preferences.favorites.flatMap(({ provider: saved, model }) =>
    accountsLike(settings, saved).flatMap((provider) => {
      const key = JSON.stringify([provider, model]);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ provider, model }];
    }),
  );
  settingsOf.set(favorites, settings);
  expanded.set(preferences.favorites, { groups: settings.instanceRollover, favorites });
  return { ...preferences, favorites };
}

/** An unstar reaches every account of the group. A star stays on the account that is listed. */
export function modelFavoriteChanges(
  providers: Parameters<typeof Shared.modelFavoriteChanges>[0],
  favorites: Favorites,
  row: Parameters<typeof Shared.modelFavoriteChanges>[2],
  favorite: boolean,
): Changes {
  const changes = Shared.modelFavoriteChanges(providers, favorites, row, favorite);
  return favorite
    ? changes
    : changes.flatMap((change) =>
        accountsLike(settingsOf.get(favorites), change.provider).map((provider) => ({
          ...change,
          provider,
        })),
      );
}
