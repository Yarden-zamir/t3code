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
 * `server` names server settings keys, and `serverValues` has the value of the save for each of
 * them. The server never reads its current value, because that one can be for one machine only.
 */
export const MachineMapShareSettingsInput = Schema.Struct({
  server: Schema.Array(Schema.String),
  /** Optional on the wire, because an older app sends only the names. Such a share is refused. */
  serverValues: Schema.optionalKey(SettingValues),
  client: SettingValues,
  /** Values that this server saved too, while another environment shares them. */
  saved: Schema.optionalKey(SettingValues),
});
export type MachineMapShareSettingsInput = typeof MachineMapShareSettingsInput.Type;

/** False when this server is not a kitshn provider: the change stays a bulk edit. */
export const MachineMapShareSettingsResult = Schema.Struct({
  shared: Schema.Boolean,
  /** This server is on kitshn, but the other machines do not have the values. */
  failed: Schema.optionalKey(Schema.Boolean),
});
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
