/**
 * Fork: the contract between a T3 server and its own clients for kitshn (K-704 to K-1609).
 * `machineMap.subscribe` sends the whole state on each change. The RPC names stay from the
 * machine map.
 */
import * as Schema from "effect/Schema";

import { EnvironmentId, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ScopedSettingValues, SettingValues } from "./machineMap.ts";

/** What a client needs of this server's kitshn connection. */
export const MachineMapClientState = Schema.Struct({
  /** kitshn answered a `register` of this server once, so it is a kitshn provider (K-704). */
  joined: Schema.Boolean,
  /** This machine on the kitshn map; the name is null before the daemon reached kitshn. */
  machine: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) })),
  /** K-709: this machine's part of the T3 settings, from its kitshn plugin state. */
  settings: ScopedSettingValues,
  /** K-1611: the provider connection to the kitshn daemon and what kitshn gave it. */
  connection: Schema.Struct({
    /** `off`: this server does not speak for the machine, with the reason in `detail`. */
    status: Schema.Literals(["off", "connecting", "registered"]),
    /** Why it is off, or why the last connection ended. */
    detail: Schema.NullOr(Schema.String),
    reachedMachines: NonNegativeInt,
    /** The accepted OAuth tunnel of this T3 Card. */
    mcpOrigin: Schema.optionalKey(Schema.String),
    /** K-1609: the daemon named a link proxy for this connection. */
    linkProxy: Schema.Boolean,
    /** Why kitshn refused the app card of this machine, or null. */
    cardError: Schema.NullOr(Schema.String),
  }),
  /**
   * The keys saved for all environments that kitshn did not take yet, after a try failed. This
   * server tries again by itself. Absent when nothing waits.
   */
  unshared: Schema.optionalKey(
    Schema.Struct({ server: Schema.Array(Schema.String), client: Schema.Array(Schema.String) }),
  ),
});
export type MachineMapClientState = typeof MachineMapClientState.Type;

/**
 * MM-1907: an environment whose threads the agents of this server can read: the server itself,
 * then each machine that a kitshn link reaches now.
 */
export const MachineMapReadableEnvironment = Schema.Struct({
  environmentId: EnvironmentId,
  /** The machine name, or the environment label of a server that is not linked. */
  name: TrimmedNonEmptyString,
});
export type MachineMapReadableEnvironment = typeof MachineMapReadableEnvironment.Type;

/**
 * MM-411 on kitshn: "All environments" settings become the shared part of `t3.settings`.
 * `server` names server settings keys.
 */
export const MachineMapShareSettingsInput = Schema.Struct({
  server: Schema.Array(Schema.String),
  /**
   * The values that the save for all environments stored. A later save can be for one environment
   * only, so the server reads the saved value itself only for a key without one.
   */
  serverValues: Schema.optionalKey(SettingValues),
  client: SettingValues,
});
export type MachineMapShareSettingsInput = typeof MachineMapShareSettingsInput.Type;

/**
 * True when the server keeps the change until kitshn has it. False when this server is not a
 * kitshn provider: the change stays a bulk edit.
 */
export const MachineMapShareSettingsResult = Schema.Struct({ shared: Schema.Boolean });
export type MachineMapShareSettingsResult = typeof MachineMapShareSettingsResult.Type;

export class MachineMapRequestError extends Schema.TaggedError<MachineMapRequestError>()(
  "MachineMapRequestError",
  {
    reason: Schema.Literals([
      "portal-unreachable",
      "join-refused",
      "desktop-only",
      "storage-failed",
      "settings-failed",
    ]),
    /** A message safe to show, such as the refusal of the portal. Never a secret. */
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Machine map (${this.reason}): ${this.detail}`;
  }
}
