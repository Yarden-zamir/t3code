/** Fork: kitshn publishing as the calling thread (`fork/kitshn/KitshnPublish.ts`). */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { hiddenWithoutKitshn } from "../../../fork/machineMap/machineAccess.ts";
import * as KitshnPublish from "../../../fork/kitshn/KitshnPublish.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    KitshnPublish.KitshnPublish,
  ],
};

const WAITING = 'Outcome "waiting": kitshn made an Ask; follow its message.';

const KitshnPublishTool = Tool.make("kitshn_publish", {
  ...shared,
  description: `Publish a workspace file or folder to kitshn as this thread and get its web address. The same path updates its page. Prefer a build folder over ".". For an exact hostname, call kitshn_address afterwards. \`leftOut\` names files that stayed out. In an error, the flag \`--to\` is \`card\`. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnPublishInput,
  success: KitshnPublish.KitshnPublishAnswer,
}).annotate(Tool.Destructive, true);

const KitshnAddressTool = Tool.make("kitshn_address", {
  ...shared,
  description: `Give a published page an exact hostname; its old address stops answering. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnAddressInput,
  success: KitshnPublish.KitshnAddressAnswer,
}).annotate(Tool.Destructive, true);

export const KitshnToolkit = Toolkit.make(
  KitshnPublishTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  KitshnAddressTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
);
