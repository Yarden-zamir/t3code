/** Fork: whether an account can take a thread now. The same answer for clients and agents. */
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";

import { exhaustedUsageWindow } from "./usageLimits.ts";

export type AccountState =
  | { readonly kind: "ready" }
  /** `windowId` is the limit that is used up. Without `until` the provider named no reset. */
  | { readonly kind: "full"; readonly windowId: string; readonly until?: string }
  | { readonly kind: "signed-out" }
  /** The provider does not say whether it is signed in. */
  | { readonly kind: "unknown-sign-in" }
  | { readonly kind: "checking" }
  | { readonly kind: "not-installed" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "off" };

/** Without a model, only the limits count that stop the whole account. */
export function accountState(
  provider: ServerProvider | undefined,
  now: number,
  model: string | null = null,
): AccountState {
  if (provider === undefined) return { kind: "checking" };
  if (!provider.enabled || provider.status === "disabled") return { kind: "off" };
  if (!isProviderAvailable(provider)) return { kind: "unavailable" };
  if (!provider.installed) {
    const pending = provider.status === "warning" && provider.auth.status === "unknown";
    return { kind: pending ? "checking" : "not-installed" };
  }
  if (provider.auth.status === "unauthenticated") return { kind: "signed-out" };
  const blocking = exhaustedUsageWindow(provider, now, model);
  if (blocking !== undefined) {
    // Several limits can be used up. This one names the last to reset.
    const window = exhaustedUsageWindow(provider, now, null) ?? blocking;
    return {
      kind: "full",
      windowId: window.id,
      ...(window.resetsAt === undefined ? {} : { until: window.resetsAt }),
    };
  }
  return { kind: provider.auth.status === "authenticated" ? "ready" : "unknown-sign-in" };
}

/** Whether `provider` can take a thread on `model` now, by its own report. The switch asks this too. */
export function hasRoom(provider: ServerProvider | undefined, model: string, now: number): boolean {
  return (
    accountState(provider, now, model).kind === "ready" &&
    provider?.models.some(
      (entry) =>
        entry.unavailableReason === undefined &&
        (entry.slug === model || entry.aliases?.includes(model) === true),
    ) === true
  );
}

/**
 * Whether the accounts page lists it without a group: a provider that one signs in to. One that is
 * off counts only when somebody set it up. A provider without any sign-in has no account.
 */
export const isListedAccount = (provider: ServerProvider, configured: boolean): boolean =>
  (provider.enabled || configured) &&
  (provider.setup?.canAuthenticate === true || provider.auth.status !== "unknown");
