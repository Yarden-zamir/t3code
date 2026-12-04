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
  description: `Publish a workspace file or folder to kitshn as this thread: a .html file becomes a page, another file a file card, a folder a static site without dot files. Prefer a build folder over ".". A new card goes to the Private room; \`card\` replaces an earlier card's bytes. No \`hostname\`: no web address. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnPublishInput,
  success: KitshnPublish.KitshnPublishAnswer,
}).annotate(Tool.Destructive, true);

const KitshnAddressTool = Tool.make("kitshn_address", {
  ...shared,
  description: `Give a kitshn page, file or folder site a new hostname; the old address stops answering. Full-access threads only. ${WAITING}`,
  parameters: KitshnPublish.KitshnAddressInput,
  success: KitshnPublish.KitshnAddressAnswer,
}).annotate(Tool.Destructive, true);

export const KitshnToolkit = Toolkit.make(
  KitshnPublishTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
  KitshnAddressTool.annotate(McpSchema.EnabledWhen, hiddenWithoutKitshn),
);
