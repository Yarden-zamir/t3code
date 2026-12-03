import type { ProviderInstanceConfig, ServerProvider } from "@t3tools/contracts";

/** Fork: stamps the settings icon of the instance on its snapshots, so no driver needs to know it. */
export const withCustomIcon = <S extends ServerProvider>(
  snapshot: S,
  icon: ProviderInstanceConfig["customIcon"],
): S => (icon ? { ...snapshot, customIcon: icon } : snapshot);
