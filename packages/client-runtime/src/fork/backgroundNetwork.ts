import type { BackgroundNetworkContact } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** Fork: what each kind of "Block background network contact" covers, for web and mobile. */
export const BACKGROUND_NETWORK_CONTACT_LABELS = {
  telemetry: msg("Usage telemetry"),
  appUpdates: msg("Automatic update checks of T3 Code"),
  providerUpdates: msg("Provider update checks and model and price lists"),
  connect: msg("T3 Connect tunnel and sign-in at start"),
  kitshn: msg("kitshn registration at start"),
} satisfies Record<BackgroundNetworkContact, string>;

/** The state line under one kind: a managed policy first, then whether it follows the main switch. */
export function backgroundNetworkKindStatus(
  state: {
    readonly policyOrganization: string | undefined;
    readonly blocked: boolean;
    readonly differs: boolean;
  },
  resolve: M = mFallback,
): string {
  if (state.policyOrganization !== undefined) {
    return resolve(
      msg`Blocked. Set by your organization's policy (${{ organization: state.policyOrganization }}).`,
    );
  }
  if (state.blocked) {
    return state.differs
      ? resolve(msg("Blocked, set here"))
      : resolve(msg("Blocked, follows the switch above"));
  }
  return state.differs
    ? resolve(msg("Allowed, set here"))
    : resolve(msg("Allowed, follows the switch above"));
}
