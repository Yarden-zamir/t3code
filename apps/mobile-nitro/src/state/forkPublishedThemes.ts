/** Fork: keeps the themes and the default theme that the servers publish (`mobilePublishedThemes`). */
import {
  publishedThemeChanges,
  type PublishedThemeServer,
} from "@t3tools/client-runtime/fork/publishedThemes";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import * as Atom from "effect/reactivity/Atom";

import { whenLaunchSettled } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import { ownPreferencesAtom, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

const serversAtom = Atom.make((get): ReadonlyArray<PublishedThemeServer> =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map((id) => {
    const config = get(serverEnvironment.configValueAtom(id));
    return {
      id,
      enabled: config?.settings.mobilePublishedThemes,
      defaultTheme: config?.settings.defaultTheme ?? "",
      defaultThemeSetAt: config?.settings.defaultThemeSetAt ?? "",
      themes: config?.environmentThemes,
    };
  }),
).pipe(
  Atom.withEquality<ReadonlyArray<PublishedThemeServer>>(
    (left, right) =>
      left.length === right.length &&
      left.every((server, index) =>
        (Object.keys(server) as Array<keyof PublishedThemeServer>).every(
          (key) => server[key] === right[index]?.[key],
        ),
      ),
  ),
  Atom.withLabel("nitro:fork-published-theme-servers"),
);

/**
 * After the first rows: the start itself draws the theme from the preferences file, so it waits
 * for no server and shows no other theme first.
 */
export function installPublishedThemes(): () => void {
  let stop: (() => void) | undefined;
  let stopped = false;
  void whenLaunchSettled().then(() => {
    if (stopped) return;
    stop = appAtomRegistry.subscribe(
      serversAtom,
      (servers) => {
        const patch = publishedThemeChanges(appAtomRegistry.get(ownPreferencesAtom), servers);
        if (patch !== null) void savePreferences(patch).catch(() => undefined);
      },
      { immediate: true },
    );
  });
  return () => {
    stopped = true;
    stop?.();
  };
}
