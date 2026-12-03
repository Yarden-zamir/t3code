import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as KitshnCli from "../../../fork/kitshn/KitshnCli.ts";
import * as KitshnConnection from "../../../fork/kitshn/KitshnConnection.ts";
import * as KitshnGrants from "../../../fork/kitshn/KitshnGrants.ts";
import * as KitshnProvider from "../../../fork/kitshn/KitshnProvider.ts";
import * as KitshnSettingsSync from "../../../fork/kitshn/KitshnSettingsSync.ts";
import { isMachineRequestNamespace } from "../../../fork/machineMap/machineAccess.ts";
import * as MachineExec from "../../../fork/machineMap/MachineExec.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MachineMapToolkit } from "./tools.ts";

/**
 * An agent on another machine reaches this server through a link. It must not ask kitshn as this
 * machine, so a machine session gets none of these tools.
 */
const refuseMachineCaller = McpInvocationContext.McpInvocationContext.pipe(
  Effect.filterOrFail(
    (scope) => !isMachineRequestNamespace(scope.requestNamespace),
    () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "The machine tools are not available to another machine.",
      }),
  ),
);

const toFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message: error.message });

/** K-709: set or clear one key of one part of the T3 settings. */
const setSetting = Effect.fn("MachineMapMcp.setSetting")(function* (
  input: typeof import("./tools.ts").MachinesSetSettingInput.Type,
) {
  const scope = yield* refuseMachineCaller;
  // A thread is an agent; `t3 tool call` without a thread credential is the owner in a shell.
  const by = scope.thread === undefined ? "owner" : "agent";
  yield* (yield* KitshnSettingsSync.KitshnSettingsSync)
    .setOne(
      {
        part: input.part,
        scope: input.scope,
        key: input.key,
        value: input.clear === true ? undefined : input.value,
      },
      by,
    )
    .pipe(Effect.mapError(toFailure));
  return { _tag: "setting", part: input.part, scope: input.scope, key: input.key };
});

export const layer = McpToolAccess.toLayer(MachineMapToolkit, {
  machines_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* refuseMachineCaller;
      const grants = yield* KitshnGrants.KitshnGrants;
      const provider = yield* KitshnProvider.KitshnProvider;
      const connection = yield* provider.connection.pipe(Stream.runHead);
      const state = yield* provider.state.pipe(Stream.runHead);
      return {
        _tag: "read",
        machine: yield* grants.machine,
        connection: {
          ...Option.getOrNull(connection),
          linkProxy: (yield* provider.linkSocket) !== null,
          cardError: Option.isSome(state) ? state.value.cardError : null,
        },
        peers: Option.isSome(state) ? state.value.peers : [],
      };
    }),
  ),
  machines_set_setting: McpToolAccess.writesEnvironment(setSetting),
  machines_command: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* refuseMachineCaller;
      const kitshn = yield* KitshnConnection.KitshnConnection;
      const threadId = scope.thread?.threadId;
      const answer = yield* kitshn
        .request({
          type: "call-op",
          op: input.op,
          input: { cardId: input.machineId },
          ...(threadId === undefined ? KitshnCli.SHELL_CLAIM : KitshnCli.threadClaim(threadId)),
        })
        .pipe(Effect.result);
      if (answer._tag === "Success") {
        return { _tag: "command", outcome: "done", result: answer.success };
      }
      const { askId } = answer.failure;
      return askId === undefined
        ? yield* toFailure(answer.failure)
        : { _tag: "command", outcome: "waiting", askId };
    }),
  ),
  // Joining changes the auth of this server, like an environment setting.
  machines_join: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* refuseMachineCaller;
      // K-1603: an agent never joins a machine. `t3 tool call` from a shell has no thread.
      if (scope.thread !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Agents do not join kitshn. Run kitshn join on the machine.",
        });
      }
      const cli = yield* KitshnCli.KitshnCli;
      const output = yield* cli.join(input).pipe(Effect.mapError(toFailure));
      if (output.exitCode !== 0) {
        return yield* toFailure({
          message:
            KitshnCli.lastLine(output.stderr) ?? `kitshn join exited with ${output.exitCode}.`,
        });
      }
      return { _tag: "joined", output: output.stdout.trim() };
    }),
  ),
  // MM-1908: the service needs a live full-access/default caller of this machine; kitshn checks
  // the level of the thread on the other machine.
  machine_exec: McpToolAccess.writes((input) =>
    MachineExec.MachineExec.pipe(Effect.flatMap((machineExec) => machineExec.exec(input))),
  ),
});
