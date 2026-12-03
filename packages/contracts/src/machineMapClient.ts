/**
 * Fork: the contract between a T3 server and its own clients for kitshn (K-704 to K-1609).
 * `machineMap.subscribe` sends the whole state on each change. The RPC names stay from the
 * machine map.
 */
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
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
 * `server` names server settings keys; the server reads their saved values.
 */
export const MachineMapShareSettingsInput = Schema.Struct({
  server: Schema.Array(Schema.String),
  client: SettingValues,
});
export type MachineMapShareSettingsInput = typeof MachineMapShareSettingsInput.Type;

/** False when this server is not a kitshn provider: the change stays a bulk edit. */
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

/**
 * MM-1908: the longest `machine_exec` run; the tool call waits for the whole run. Revisit when
 * long runs need a job with its own status.
 */
const MACHINE_EXEC_MAX_TIMEOUT_SECONDS = 90;
/** MM-1908: the most bytes of stdout and of stderr that `machine_exec` returns. */
export const MACHINE_EXEC_MAX_OUTPUT_BYTES = 50_000;

export const MachineExecInput = Schema.Struct({
  machine: TrimmedNonEmptyString.annotate({
    description: "Id or name of the other machine, as machines_read lists it. Names ignore case.",
  }),
  command: TrimmedNonEmptyString.annotate({
    description:
      "Shell command. kitshn runs it with `sh -c` on that machine, as the user of its kitshn daemon, also when T3 does not run there. It gets no stdin, and stdout holds stderr too.",
  }),
  cwd: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({
      description:
        "Working directory on that machine. Omit for the home directory of the user that runs it. A project path from t3_project_list on that machine works.",
    }),
  ),
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: MACHINE_EXEC_MAX_TIMEOUT_SECONDS }),
    ).annotate({
      description: `Seconds before the command and its child processes stop. Default 30, at most ${MACHINE_EXEC_MAX_TIMEOUT_SECONDS}.`,
    }),
  ),
});
export type MachineExecInput = typeof MachineExecInput.Type;

export const MachineExecResult = Schema.Union([
  Schema.Struct({
    /** The name of the machine that ran the command. */
    machine: TrimmedNonEmptyString,
    /** `timedOut`: the timeout stopped the command. */
    outcome: Schema.Literals(["exited", "timedOut"]),
    exitCode: Schema.NullOr(Schema.Int),
    /** The signal that ended the command, such as `SIGKILL` after a timeout. */
    signal: Schema.NullOr(Schema.String),
    stdout: Schema.String,
    stderr: Schema.String,
    /** The stream had more than `MACHINE_EXEC_MAX_OUTPUT_BYTES`; its text ends with a marker. */
    stdoutTruncated: Schema.Boolean,
    stderrTruncated: Schema.Boolean,
    durationMs: NonNegativeInt,
  }),
  /** kitshn made an Ask. The run does not start: send the call again after the approval. */
  Schema.Struct({
    machine: TrimmedNonEmptyString,
    outcome: Schema.Literal("waiting"),
    proposalId: Schema.String,
    message: Schema.String,
  }),
]);
export type MachineExecResult = typeof MachineExecResult.Type;

/**
 * MM-1919: the WebSocket route of `t3 machine exec`. The CLI opens it on its own server with the
 * MCP credential of its thread; that server runs the command through kitshn `exec.run`. Binary
 * frames carry the data: one channel byte (`MachineExecStreamChannel`), then bytes. Text frames
 * carry `MachineExecStreamMessage` as JSON.
 */
export const MACHINE_EXEC_STREAM_PATH = "/mcp/machine-exec";

export const MachineExecStreamChannel = { stdin: 0, stdout: 1, stderr: 2 } as const;
export type MachineExecStreamChannel =
  (typeof MachineExecStreamChannel)[keyof typeof MachineExecStreamChannel];

export const MachineExecStreamMessage = Schema.Union([
  /** The first frame from the caller. The stream has no time limit unless it sets one. */
  Schema.Struct({
    type: Schema.Literal("start"),
    ...MachineExecInput.fields,
    timeoutSeconds: Schema.optionalKey(PositiveInt),
  }),
  /** From the caller: its stdin ended. */
  Schema.Struct({ type: Schema.Literal("eof") }),
  /** From both ends, so that an idle stream shows that the other end is still there. */
  Schema.Struct({ type: Schema.Literal("ping") }),
  /** From the server: the run waits for the owner's approval in kitshn. */
  Schema.Struct({ type: Schema.Literal("waiting"), proposalId: Schema.String }),
  /** The last frame from the target, after all output. */
  Schema.Struct({
    type: Schema.Literal("exit"),
    outcome: Schema.Literals(["exited", "timedOut", "stopped"]),
    exitCode: Schema.NullOr(Schema.Int),
    message: Schema.optionalKey(Schema.String),
  }),
  /** A refusal or failure before the command ran. The last frame. */
  Schema.Struct({ type: Schema.Literal("error"), message: Schema.String }),
]);
export type MachineExecStreamMessage = typeof MachineExecStreamMessage.Type;
export type MachineExecStreamStart = Extract<MachineExecStreamMessage, { readonly type: "start" }>;
