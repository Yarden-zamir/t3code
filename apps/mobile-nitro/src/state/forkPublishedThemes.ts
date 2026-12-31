/** Fork: keeps the themes that the servers publish among the added themes (`mobilePublishedThemes`). */
import {
  publishedThemesPatch,
  type PublishedThemeServer,
} from "@t3tools/client-runtime/fork/publishedThemes";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import * as Atom from "effect/reactivity/Atom";

import { whenLaunchSettled } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import { readPreferences, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

type Servers = ReadonlyArray<PublishedThemeServer | null>;

const serversAtom = Atom.make((get): Servers =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map((environmentId) => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    return config === null
      ? null
      : {
          enabled: config.settings.mobilePublishedThemes,
          themes: config.environmentThemes,
          defaultTheme: config.settings.defaultTheme,
        };
  }),
).pipe(
  Atom.withEquality<Servers>(
    (left, right) =>
      left.length === right.length &&
      left.every((server, index) => {
        const other = right[index] ?? null;
        return (
          server === other ||
          (server !== null &&
            other !== null &&
            server.enabled === other.enabled &&
            server.themes === other.themes &&
            server.defaultTheme === other.defaultTheme)
        );
      }),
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
        const patch = publishedThemesPatch(readPreferences(), servers);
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
