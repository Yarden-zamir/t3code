import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../../serverSettings.ts";
import * as KitshnGrants from "./KitshnGrants.ts";

/**
 * The kitshn map name of this machine while the setting asks for it and the owner set no
 * `environmentName`, else undefined: the upstream label stays.
 */
export function kitshnEnvironmentLabel(
  enabled: boolean,
  environmentName: string,
  machineName: string | null,
) {
  const name = machineName?.trim();
  return enabled && environmentName.trim() === "" && name ? name : undefined;
}

export const withKitshnMachineLabel = Effect.fn("KitshnGrants.withKitshnMachineLabel")(function* (
  upstream: Effect.Effect<ExecutionEnvironmentDescriptor>,
) {
  const descriptor = upstream.pipe(
    Effect.map((current) => ({
      ...current,
      capabilities: {
        ...current.capabilities,
        providerTypeIcons: true,
        saveForAll: true,
        sidebarTabEdits: true,
        threadOnlyIfIdle: true,
      },
    })),
  );
  const grants = yield* Effect.serviceOption(KitshnGrants.KitshnGrants);
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  if (Option.isNone(grants) || Option.isNone(settings)) return descriptor;
  return Effect.gen(function* () {
    const current = yield* descriptor;
    // The setting key keeps its map name, so saved settings stay valid.
    const { environmentLabelFromMachineMap, environmentName } =
      yield* settings.value.getSettings.pipe(
        Effect.orElseSucceed(() => ({
          environmentLabelFromMachineMap: false,
          environmentName: "",
        })),
      );
    const machine = yield* grants.value.machine;
    const kitshnLabel = kitshnEnvironmentLabel(
      environmentLabelFromMachineMap,
      environmentName,
      machine?.name ?? null,
    );
    return {
      ...current,
      label: kitshnLabel ?? current.label,
      labelFromKitshn: kitshnLabel !== undefined,
    };
  });
});
