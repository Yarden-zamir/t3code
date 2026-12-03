/**
 * Fork: the machine tools. They call the kitshn 3 daemon of this machine. A call of an agent runs
 * as the attested subject of its thread, which holds only the grants that the owner gave it on
 * kitshn. The tool names stay from the machine map. `machine_exec` is the kitshn op `exec.call`.
 */
import {
  MACHINE_EXEC_MAX_OUTPUT_BYTES,
  MachineExecInput,
  MachineExecResult,
  OrchestratorMcpFailure,
  SettingScope,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as KitshnCli from "../../../fork/kitshn/KitshnCli.ts";
import * as KitshnConnection from "../../../fork/kitshn/KitshnConnection.ts";
import * as KitshnGrants from "../../../fork/kitshn/KitshnGrants.ts";
import * as KitshnProvider from "../../../fork/kitshn/KitshnProvider.ts";
import * as KitshnSettingsSync from "../../../fork/kitshn/KitshnSettingsSync.ts";
import * as MachineExec from "../../../fork/machineMap/MachineExec.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    KitshnProvider.KitshnProvider,
    KitshnSettingsSync.KitshnSettingsSync,
    KitshnGrants.KitshnGrants,
    KitshnConnection.KitshnConnection,
    KitshnCli.KitshnCli,
    MachineExec.MachineExec,
  ],
};

/** Appended to every tool that asks kitshn. */
const KITSHN_NOTE =
  "The call goes to the kitshn daemon of this machine. It fails when this machine has no joined, running kitshn 3 daemon. A call of an agent thread holds only the grants that the owner gave that thread on kitshn.";

const MachinesReadTool = Tool.make("machines_read", {
  ...shared,
  description: `Read what kitshn shows this machine. Changes nothing. The result is {"_tag":"read", machine, connection, peers}: machine is {id, name} of this machine on kitshn, or null before it registered. connection is {status ("off", "connecting" or "registered"), detail (why it is off or why the last connection ended), linkProxy (boolean), cardError (why kitshn refused the T3 card of this machine, or null)}. peers lists the cards of other machines that this machine reaches, as {cardId, machineId, address}. ${KITSHN_NOTE}`,
  success: Schema.Unknown,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const MachinesSetSettingInput = Schema.Struct({
  part: Schema.Literals(["machine", "shared"]).annotate({
    description:
      "machine: this machine's own value, which applies over the shared one. shared: the value of every machine on kitshn. Only the owner sets shared, so an agent thread is refused.",
  }),
  scope: SettingScope.annotate({
    description: "server: T3 server settings (settings.json). client: settings of all client apps.",
  }),
  key: TrimmedNonEmptyString.annotate({
    description:
      "Top-level settings key, for example recoverInterruptedTurns. Any key works except the machine-local ones, such as paths and secrets.",
  }),
  value: Schema.optionalKey(
    Schema.Unknown.annotate({
      description: "New value, in the type of the settings schema. Omit with clear.",
    }),
  ),
  clear: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "True removes the value from that part, also when `value` is set.",
    }),
  ),
});

const MachinesSetSettingTool = Tool.make("machines_set_setting", {
  ...shared,
  description: `Set or clear one T3 setting in the state that kitshn keeps: this machine's own part, or the shared part of every machine. Each machine applies the shared part, then its own part over it. It cannot change the part of another machine. The result is {"_tag":"setting", part, scope, key}. ${KITSHN_NOTE}`,
  parameters: MachinesSetSettingInput,
  success: Schema.Unknown,
}).annotate(Tool.Destructive, true);

export const MachinesCommandInput = Schema.Struct({
  machineId: TrimmedNonEmptyString.annotate({
    description: "machineId of a peer from machines_read, or the id of this machine.",
  }),
  op: Schema.Literals(KitshnProvider.COMMAND_OPS).annotate({
    description: "The T3 op that the machine runs.",
  }),
});

const MachinesCommandTool = Tool.make("machines_command", {
  ...shared,
  description: `Run a T3 op on a machine through kitshn (kitshn op). The result is {"_tag":"command", outcome} with outcome "done" and result, or "waiting" and askId: an approver must allow it on kitshn, then send the same call again. A refusal fails with its reason. t3.restart_server and t3.stop_all_agents stop the running agent turns there, the caller's too when it runs there. ${KITSHN_NOTE}`,
  parameters: MachinesCommandInput,
  success: Schema.Unknown,
}).annotate(Tool.Destructive, true);

export const MachinesJoinInput = Schema.Struct({
  code: TrimmedNonEmptyString.annotate({
    description: "One-time join code from Add machine on the kitshn map.",
  }),
  server: TrimmedNonEmptyString.annotate({
    description: "The kitshn address, for example https://kit.example.com.",
  }),
});

const MachinesJoinTool = Tool.make("machines_join", {
  ...shared,
  description:
    'Join this machine to kitshn with a one-time join code: it runs `kitshn join` of the machine\'s kitshn 3. Agents cannot join. On a machine, the owner runs `kitshn join <code> --server <address>` in a shell. The result is {"_tag":"joined", output}.',
  parameters: MachinesJoinInput,
  success: Schema.Unknown,
}).annotate(Tool.Destructive, true);

const MachineExecTool = Tool.make("machine_exec", {
  ...shared,
  description: `Run a shell command on another machine through kitshn (the op exec.call), as the user of its kitshn daemon; T3 there is not needed, so it can repair T3. Use it for work that needs that machine: logs, builds, git, services. It runs with sh -c, so not on Windows. The calling thread needs the level control on that machine on kitshn, and a live full-access/default caller with orchestration, worktree and pull-requests tool capabilities. When an approver must allow it, the call waits for the answer within the timeout, then runs. If no answer comes in time, the result is outcome "waiting" with proposalId (the kitshn Ask id): tell the user, and send the call again once they allowed it. The call waits for the command, at most the timeout. exitCode is null after a timeout. In a shell, \`t3 machine exec <machine> -- <command>\` streams the output for up to 10 minutes. The result is {machine, outcome ("exited" or "timedOut"), exitCode, signal, stdout, stderr, stdoutTruncated, stderrTruncated, durationMs} or {machine, outcome "waiting", proposalId, message}. stdout and stderr each keep ${MACHINE_EXEC_MAX_OUTPUT_BYTES} bytes, then a truncation marker.`,
  parameters: MachineExecInput,
  success: MachineExecResult,
}).annotate(Tool.Destructive, true);

export const MachineMapToolkit = Toolkit.make(
  MachinesReadTool,
  MachinesSetSettingTool,
  MachinesCommandTool,
  MachinesJoinTool,
  MachineExecTool,
);
