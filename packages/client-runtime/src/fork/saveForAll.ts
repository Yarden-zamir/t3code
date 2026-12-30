/** Fork: a save with "All environments" that one connected machine gives to kitshn (MM-411). */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SaveForAllInput, SaveForAllResult } from "@t3tools/contracts/forkSaveForAll";
import {
  isMachineLocalSetting,
  type SettingScope,
  type SettingValues,
} from "@t3tools/contracts/machineMap";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Struct from "effect/Struct";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import {
  type AtomCommand,
  type AtomCommandOptions,
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "../state/runtime.ts";

/** The notice of a setting that did not reach the other machines. */
export function notSharedText(key: string, m: M) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  const setting = words.charAt(0).toUpperCase() + words.slice(1);
  return {
    title: m(msg`Not shared: ${{ setting }}`),
    description: m(msg("Your other machines did not get it. Change it again to share it.")),
  };
}

interface SettingsSave {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch };
}

export function createSaveForAll<R, E, SaveError>(app: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly machineMapState: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<MachineMapClientState, unknown>>;
  readonly updateSettings: AtomCommand<SettingsSave, ServerSettings, SaveError>;
  readonly canWrite: (environmentId: EnvironmentId) => boolean;
  /** Runs its argument after the last step of a slider. */
  readonly later: (share: () => void) => void;
  /** Shows the notice of one setting, or closes it once a share worked. */
  readonly show: (key: string, isShared: boolean) => void;
}) {
  const command = createEnvironmentRpcCommand(app.runtime, {
    label: "environment-data:machine-map:save-for-all",
    tag: WS_METHODS.machineMapSaveForAll,
    concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
  });
  /** The connected machines on kitshn. Mounted, because a save reads it at once. */
  const kitshnMachinesAtom = Atom.make((get) => {
    const machines = new Map<EnvironmentId, { canShare: boolean }>();
    for (const [environmentId, { connection, serverConfig }] of get(app.presentationsAtom)) {
      if (connection.phase !== "connected") continue;
      const result = get(app.machineMapState({ environmentId, input: {} }));
      if (!AsyncResult.isSuccess(result) || !result.value.joined) continue;
      machines.set(environmentId, {
        canShare: serverConfig?.environment.capabilities.saveForAll === true,
      });
    }
    return machines;
  });
  const kitshnMachines = () => app.registry.get(kitshnMachinesAtom);

  /** The machine that publishes: the first of `connected` that is on kitshn and can share. */
  const publisherOf = (connected: ReadonlyArray<EnvironmentId>) =>
    connected.find((id) => kitshnMachines().get(id)?.canShare === true && app.canWrite(id)) ?? null;

  const tell = (status: SaveForAllResult["status"], keys: ReadonlyArray<string>) => {
    // Without kitshn on a connected machine, nobody expects a share.
    if (status === "notOnKitshn" && kitshnMachines().size === 0) return;
    for (const key of keys) app.show(key, status === "published");
  };
  /** These settings are saved, but not for all machines. */
  const notShared = (scope: SettingScope, patch: object) =>
    tell(
      "notOnKitshn",
      Object.keys(patch).filter((key) => !isMachineLocalSetting(scope, key)),
    );

  const save = (publisher: EnvironmentId, input: SaveForAllInput, options?: AtomCommandOptions) => {
    const target = { environmentId: publisher, input };
    const sent = runAtomCommand(app.registry, command, target, options);
    void sent.then((result) => {
      if (result._tag === "Success") tell(result.value.status, result.value.keys);
      // The app holds these already, so no error of a save tells that the request was lost.
      else if (input.client) notShared("client", input.client);
    });
    return sent;
  };

  /** The usual save of one machine, which the publisher also gives to kitshn. */
  const saveSettings = async (
    publisher: EnvironmentId | null,
    request: SettingsSave,
    options?: AtomCommandOptions,
  ): Promise<AtomCommandResult<ServerSettings, unknown>> => {
    const { deviceHosts, ...patch } = request.input.patch;
    // The usual save checks SSH hosts, and they belong to one machine.
    if (request.environmentId !== publisher || deviceHosts !== undefined) {
      return runAtomCommand(app.registry, app.updateSettings, request, options);
    }
    const result = await save(publisher, { patch }, options);
    return result._tag === "Success"
      ? AsyncResult.success(result.value.settings!)
      : AsyncResult.failure(result.cause);
  };
  /** After the saves of `patch`, which `saved` took. */
  const settle = (
    publisher: EnvironmentId | null,
    saved: ReadonlyArray<EnvironmentId>,
    patch: ServerSettingsPatch,
  ) => {
    if (saved.length > 0 && !saved.some((id) => id === publisher)) notShared("server", patch);
  };

  interface Step {
    readonly publisher: EnvironmentId;
    readonly values: SettingValues;
  }
  /** The last step of each setting that only the app stores. Settings of one step go together. */
  const waiting = new Map<string, Step>();
  const shareStep = (step: Step) => {
    const keys = Object.keys(step.values).filter((key) => waiting.get(key) === step);
    for (const key of keys) waiting.delete(key);
    if (keys.length > 0) void save(step.publisher, { client: Struct.pick(step.values, keys) });
  };
  return {
    kitshnMachinesAtom,
    publisherOf,
    notShared,
    save,
    saveSettings,
    settle,
    /** Shares what this app stored for all machines, one pause after the last step of each value. */
    shareLater: (publisher: EnvironmentId | null, values: SettingValues) => {
      if (publisher === null) return notShared("client", values);
      const step = { publisher, values };
      for (const key of Object.keys(values)) waiting.set(key, step);
      app.later(() => shareStep(step));
    },
    shareNow: () => {
      for (const step of new Set(waiting.values())) shareStep(step);
    },
  };
}
