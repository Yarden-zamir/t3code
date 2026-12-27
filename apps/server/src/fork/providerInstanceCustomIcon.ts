import { providerTypeKey, type ProviderTypeIcons } from "@t3tools/contracts/forkSettings";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

/** Fork: stamps the settings icon of the instance on its snapshots, so no driver needs to know it. */
export const withCustomIcon = <S extends ServerProvider>(
  snapshot: S,
  icon: ProviderInstanceConfig["customIcon"],
): S => (icon ? { ...snapshot, customIcon: icon } : snapshot);

/**
 * Fork: gives each instance without an own icon the icon of its kind. The registry handles both as
 * the icon of the instance, so a change shows at once and restarts no session.
 */
export const withProviderTypeIcons = (
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  icons: ProviderTypeIcons,
): Record<string, ProviderInstanceConfig> =>
  Object.fromEntries(
    Object.entries(instances).map(([id, instance]) => {
      const key = instance.customIcon ? null : providerTypeKey(instance);
      if (key === null || !Object.hasOwn(icons, key)) return [id, instance];
      const customIcon = { ...icons[key]!, fromType: true };
      return [id, { ...instance, customIcon }];
    }),
  );
