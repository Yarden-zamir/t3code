/** Fork: kitshn publishing as the calling thread (`fork/kitshn/KitshnPublish.ts`). */
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";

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

const WAITING =
  'When kitshn makes an Ask, a step does not run and the result is {outcome "waiting", askId, card, message}: follow the message.';

const KitshnPublishTool = Tool.make("kitshn_publish", {
  ...shared,
  description: `Publish a file or folder of this thread's workspace to kitshn: a .html file becomes a page, another file a file card, a folder a static site without dot files. Path "." is the whole workspace; prefer a build folder. A new card goes into the Private room; pass card to replace the bytes of an earlier one. Without hostname the card has no web address. Runs as this thread with the kitshn CLI of this machine, so kitshn applies the grants of this thread. Full-access threads only. ${WAITING} Else the result is {card, kind (page, file or folder), address, updated, files}.`,
  parameters: KitshnPublish.KitshnPublishInput,
  success: KitshnPublish.KitshnPublishAnswer,
}).annotate(Tool.Destructive, true);

const KitshnAddressTool = Tool.make("kitshn_address", {
  ...shared,
  description: `Give a kitshn page, file or folder site a new hostname. The old address stops answering. Runs like kitshn_publish. Full-access threads only. ${WAITING} Else the result is {card, address}.`,
  parameters: KitshnPublish.KitshnAddressInput,
  success: KitshnPublish.KitshnAddressAnswer,
}).annotate(Tool.Destructive, true);

export const KitshnToolkit = Toolkit.make(KitshnPublishTool, KitshnAddressTool);
