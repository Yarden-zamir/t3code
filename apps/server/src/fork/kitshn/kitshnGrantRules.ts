/**
 * Fork: what a kitshn level on this server's `t3-app` card gives in T3. The daemon decides who
 * holds which level (`check`); these pure functions turn a level into T3 access.
 */
import {
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthRelayWriteScope,
  MACHINE_LEVEL_SCOPES,
} from "@t3tools/contracts";

import type { Level } from "./KitshnConnection.ts";

/** The T3 level of each kitshn level on the app card, lowest first. */
const APP_LEVELS = { view: "read", use: "standard", control: "admin" } as const satisfies Record<
  Level,
  string
>;
export type AppLevel = (typeof APP_LEVELS)[Level];

/** The card kind of the card of each T3 server. A plugin creates only its own kinds (`t3`, `t3-<name>`). */
export const APP_CARD_KIND = "t3-app";

/** The key of the app card in `AccessVisitor.levels`. */
export const APP_RESOURCE_ID = "app";

export const appLevelOf = (level: Level): AppLevel => APP_LEVELS[level];

/** The T3 level that `check` gave for the app card, or null. */
export const appLevel = (levels: Readonly<Record<string, string>>): AppLevel | null => {
  const level = levels[APP_RESOURCE_ID];
  return (Object.values(APP_LEVELS) as ReadonlyArray<string>).includes(level ?? "")
    ? (level as AppLevel)
    : null;
};

/**
 * The scopes of an app level: the machine map scopes of that level. As for a browser client of
 * the map (MM-922), a session that the Access cookie gets never mints pairing links or relay
 * grants that outlive the grant.
 */
export const appLevelScopes = (level: AppLevel): ReadonlyArray<AuthEnvironmentScope> =>
  MACHINE_LEVEL_SCOPES[level].filter(
    (scope) => scope !== AuthAccessWriteScope && scope !== AuthRelayWriteScope,
  );

/** True when a session holds no scope above the app level in `levels`. */
export const sessionAllowed = (
  session: { readonly scopes: ReadonlyArray<AuthEnvironmentScope> },
  levels: Readonly<Record<string, string>>,
) => {
  const level = appLevel(levels);
  if (level === null) return false;
  const allowed = new Set(appLevelScopes(level));
  return session.scopes.every((scope) => allowed.has(scope));
};

/**
 * MM-1311: the `https://` origins of the T3 app cards in this machine's reach. Their pages are
 * trusted like the explicit list while the link holds. Only a bare host becomes an origin.
 */
export const peerOriginsOf = (
  peers: ReadonlyArray<{ readonly address: string; readonly kind?: string }>,
): ReadonlyArray<string> =>
  peers.flatMap((peer) => (peer.kind === APP_CARD_KIND ? (hostOrigin(peer.address) ?? []) : []));

const hostOrigin = (host: string): string | null => {
  const url = URL.parse(`https://${host}`);
  return url !== null && url.host === host.toLowerCase() ? url.origin : null;
};
