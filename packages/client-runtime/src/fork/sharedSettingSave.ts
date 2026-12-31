/**
 * Fork: one save of a setting that each write replaces whole, such as the sidebar tabs. It is the
 * `save` of `createEditQueue`. Web, desktop and the phone use it.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  type AtomCommandOptions,
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "../state/runtime.ts";

const ANSWER_WITHIN_MS = 10_000;

/** Interrupted by its time limit, so that the server can go on with the next write. */
const inTime = () => ({ signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });

export function createSharedSettingSave<R, E>(app: {
  readonly runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly updateSettings: (
    request: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch: ServerSettingsPatch };
    },
    options: AtomCommandOptions,
  ) => Promise<AtomCommandResult<ServerSettings, unknown>>;
  /** `error` is null when the server did not answer. */
  readonly showFailure: (key: keyof ServerSettings, error: unknown) => void;
}) {
  const readSettings = createEnvironmentRpcCommand(app.runtime, {
    label: "environment-data:server:read-settings",
    tag: WS_METHODS.serverGetSettings,
  });
  return async function save<Key extends keyof ServerSettings>(
    environmentId: EnvironmentId,
    key: Key,
    value: ServerSettings[Key],
  ): Promise<{ readonly value: ServerSettings[Key] | null; readonly isConfirmed: boolean }> {
    const patch = { environmentId, input: { patch: { [key]: value } as ServerSettingsPatch } };
    const options = inTime();
    const result = await app.updateSettings(patch, options);
    if (result._tag === "Success") return { value: result.value[key], isConfirmed: true };
    if (!options.signal.aborted && !isAtomCommandOutcomeUnknown(result)) {
      if (!isAtomCommandInterrupted(result)) app.showFailure(key, squashAtomCommandFailure(result));
      return { value: null, isConfirmed: true };
    }
    app.showFailure(key, null);
    const read = { environmentId, input: {} };
    const settings = await runAtomCommand(app.registry, readSettings, read, inTime());
    return { value: settings._tag === "Success" ? settings.value[key] : null, isConfirmed: false };
  };
}
