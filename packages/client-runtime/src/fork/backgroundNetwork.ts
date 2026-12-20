import {
  allowsBackgroundNetwork,
  type BackgroundNetworkContact,
  type BackgroundNetworkOverrides,
  RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/**
 * Fork: the background network settings of a server that follows them, else null. An upstream
 * server decodes them as defaults it never reads, so its config alone cannot tell.
 */
export function backgroundNetworkControlSettings(
  config: Pick<ServerConfig, "environment" | "settings"> | null,
) {
  return config?.environment.capabilities?.backgroundNetworkControl === true
    ? config.settings
    : null;
}

/**
 * Fork: the overrides a switch shows and builds on. Each switch writes the whole record, and the
 * server's settings can arrive after the save answers, so the record this client wrote last
 * counts until the settings show it. Returns `saved` itself once they do, so callers can drop it.
 */
export function pendingBackgroundNetworkOverrides(
  saved: BackgroundNetworkOverrides,
  written: BackgroundNetworkOverrides | null,
): BackgroundNetworkOverrides {
  return written === null || Equal.equals(saved, written) ? saved : written;
}

/** Fork: the kinds of background contact in the order web and mobile list them. */
export const BACKGROUND_NETWORK_CONTACT_ORDER = [
  "appUpdates",
  "providerUpdates",
  "kitshn",
  "connect",
  "telemetry",
] as const satisfies ReadonlyArray<BackgroundNetworkContact>;

/** Fork: the name of each kind of background contact, for web and mobile. */
export const BACKGROUND_NETWORK_CONTACT_LABELS = {
  telemetry: msg("Usage telemetry"),
  appUpdates: msg("T3 Code updates"),
  providerUpdates: msg("Provider updates"),
  connect: msg("T3 Connect"),
  kitshn: msg("kitshn"),
} satisfies Record<BackgroundNetworkContact, string>;

/** Fork: what each kind contacts and why, one line. */
export const BACKGROUND_NETWORK_CONTACT_DESCRIPTIONS = {
  telemetry: msg("Sends pseudonymous usage events to T3 Code's analytics."),
  appUpdates: msg("Checks GitHub for new T3 Code releases, so updates can install."),
  providerUpdates: msg("Checks for new agent CLI versions and refreshes model and price lists."),
  connect: msg(
    "Signs in to T3 Connect at start, so other devices can reach this one through the tunnel.",
  ),
  kitshn: msg(
    "Connects to the kitshn app on this machine, if installed, to join your machine map. Does nothing without kitshn.",
  ),
} satisfies Record<BackgroundNetworkContact, string>;

/** Whether the recommended defaults allow `contact`. */
function backgroundNetworkRecommended(contact: BackgroundNetworkContact): boolean {
  return allowsBackgroundNetwork(
    {
      blockBackgroundNetwork: true,
      backgroundNetworkOverrides: RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
    },
    contact,
    undefined,
  );
}

/** The state line under one kind: a managed policy first, then on or off and whether it is recommended. */
export function backgroundNetworkKindStatus(
  state: {
    readonly contact: BackgroundNetworkContact;
    readonly policyOrganization: string | undefined;
    readonly allowed: boolean;
  },
  resolve: M = mSource,
): string {
  if (state.policyOrganization !== undefined) {
    return resolve(
      msg`Blocked. Set by your organization's policy (${{ organization: state.policyOrganization }}).`,
    );
  }
  const recommended = backgroundNetworkRecommended(state.contact) === state.allowed;
  if (state.allowed) {
    return recommended
      ? resolve(msg("On, recommended"))
      : resolve(msg({ context: "state of a background network contact" })`On`);
  }
  return recommended
    ? resolve(msg("Off, recommended"))
    : resolve(msg({ context: "state of a background network contact" })`Off`);
}
