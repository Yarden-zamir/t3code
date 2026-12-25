/** Fork: whether an account can take a thread now. The same answer for clients and agents. */
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

export function accountState(provider: ServerProvider | undefined, now: number): AccountState {
  if (provider === undefined) return { kind: "checking" };
  if (!provider.enabled || provider.status === "disabled") return { kind: "off" };
  if (!isProviderAvailable(provider)) return { kind: "unavailable" };
  if (!provider.installed) {
    const pending = provider.status === "warning" && provider.auth.status === "unknown";
    return { kind: pending ? "checking" : "not-installed" };
  }
  if (provider.auth.status === "unauthenticated") return { kind: "signed-out" };
  const window = exhaustedUsageWindow(provider, now, null);
  if (window !== undefined) {
    return {
      kind: "full",
      windowId: window.id,
      ...(window.resetsAt === undefined ? {} : { until: window.resetsAt }),
    };
  }
  return { kind: provider.auth.status === "authenticated" ? "ready" : "unknown-sign-in" };
}

/** The first account of a group, in its order, that can take a thread now. */
export const firstWithRoom = (
  instanceIds: ReadonlyArray<ProviderInstanceId>,
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): ProviderInstanceId | undefined =>
  instanceIds.find(
    (instanceId) =>
      accountState(
        providers.find((provider) => provider.instanceId === instanceId),
        now,
      ).kind === "ready",
  );
