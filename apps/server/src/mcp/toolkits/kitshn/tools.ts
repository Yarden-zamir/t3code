/** Fork: kitshn publishing as the calling thread (`fork/kitshn/KitshnPublish.ts`). */
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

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
  description: `Publish a workspace file or folder to kitshn; gives its web address. The same path updates its page. Prefer a build folder over ".". Exact hostname: kitshn_address. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnPublishInput,
  success: KitshnPublish.KitshnPublishAnswer,
}).annotate(Tool.Destructive, true);

const KitshnAddressTool = Tool.make("kitshn_address", {
  ...shared,
  description: `Give a page or file card an exact hostname; its old address stops answering. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnAddressInput,
  success: KitshnPublish.KitshnAddressAnswer,
}).annotate(Tool.Destructive, true);

export const KitshnToolkit = Toolkit.make(
  KitshnPublishTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  KitshnAddressTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
);
