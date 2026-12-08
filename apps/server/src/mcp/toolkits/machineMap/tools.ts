/**
 * Fork: the machine tools. They call the kitshn 3 daemon of this machine. A call of an agent runs
 * as the attested subject of its thread, which holds only the grants that the owner gave it on
 * kitshn. The tool names stay from the machine map. `machine_exec` is the kitshn op `exec.run` (`wait: true`).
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
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as KitshnCli from "../../../fork/kitshn/KitshnCli.ts";
import * as KitshnConnection from "../../../fork/kitshn/KitshnConnection.ts";
import * as KitshnGrants from "../../../fork/kitshn/KitshnGrants.ts";
import * as KitshnProvider from "../../../fork/kitshn/KitshnProvider.ts";
import * as KitshnSettingsSync from "../../../fork/kitshn/KitshnSettingsSync.ts";
import { hiddenWithoutKitshn } from "../../../fork/machineMap/machineAccess.ts";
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

const MachinesReadTool = Tool.make("machines_read", {
  ...shared,
  description:
    "Read this machine's kitshn state: its id and name, the connection, and the other machines it reaches (`machineId`, `address`).",
  success: Schema.Unknown,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const MachinesSetSettingInput = Schema.Struct({
  part: Schema.Literals(["machine", "shared"]).annotate({
    description:
      "machine: this machine only; it wins over shared. shared: every machine; only the owner sets it, so agents are refused.",
  }),
  scope: SettingScope.annotate({
    description: "server: T3 server settings (settings.json). client: settings of all client apps.",
  }),
  key: TrimmedNonEmptyString.annotate({
    description:
      "Top-level settings key, such as recoverInterruptedTurns. Machine-local keys (paths, secrets) are refused.",
  }),
  value: Schema.optionalKey(
    Schema.Unknown.annotate({
      description: "In the settings schema's type. Omit with clear.",
    }),
  ),
  clear: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "True removes the value from that part.",
    }),
  ),
});

const MachinesSetSettingTool = Tool.make("machines_set_setting", {
  ...shared,
  description:
    "Set or clear one T3 setting that kitshn keeps, in this machine's part or the shared part. Not another machine's part.",
  parameters: MachinesSetSettingInput,
  success: Schema.Unknown,
}).annotate(Tool.Destructive, true);

export const MachinesCommandInput = Schema.Struct({
  machineId: TrimmedNonEmptyString.annotate({
    description: "A machineId from machines_read.",
  }),
  op: Schema.Literals(KitshnProvider.COMMAND_OPS),
});

const MachinesCommandTool = Tool.make("machines_command", {
  ...shared,
  description:
    'Run a T3 op on a machine through kitshn. Outcome "waiting": an approver must allow it on kitshn, then send the same call again. t3.restart_server and t3.stop_all_agents stop the agent turns there, yours too.',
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
  description: "Join this machine to kitshn with a one-time join code (`kitshn join`).",
  parameters: MachinesJoinInput,
  success: Schema.Unknown,
}).annotate(Tool.Destructive, true);

const MachineExecTool = Tool.make("machine_exec", {
  ...shared,
  description: `Run a shell command on another machine through kitshn, as its kitshn daemon's user. T3 need not run there, so it can repair T3. Use it for work on that machine: logs, builds, git, services. Not on Windows. The thread needs level control on that machine. Outcome "waiting": an approver must allow it; tell the user and send the call again once allowed. stdout and stderr keep ${MACHINE_EXEC_MAX_OUTPUT_BYTES} bytes each. Longer runs: \`t3 machine exec <machine> -- <command>\` in a shell streams for up to 10 minutes.`,
  parameters: MachineExecInput,
  success: MachineExecResult,
}).annotate(Tool.Destructive, true);

export const MachineMapToolkit = Toolkit.make(
  MachinesReadTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  MachinesSetSettingTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  MachinesCommandTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  // Agents never join; the owner joins from a shell.
  MachinesJoinTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads),
  MachineExecTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
);
