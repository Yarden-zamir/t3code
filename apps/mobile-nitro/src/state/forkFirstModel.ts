import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { accountGroupOf } from "@t3tools/shared/forkAccounts";

const firstModels = new Map<string, ModelSelection>();

/** Fork: the first value of a new chat. In a group of accounts it stays, so it is what is sent. */
export function firstModel(
  threadId: string,
  config: ServerConfig | null,
  project: { readonly environmentId: string; readonly id: string } | null,
  resolve: () => ModelSelection | null,
): ModelSelection | null {
  const key = JSON.stringify([threadId, project?.environmentId, project?.id]);
  const isGrouped = (model: ModelSelection) => accountGroupOf(config?.settings, model.instanceId);
  const kept = firstModels.get(key);
  if (kept && isGrouped(kept)) return kept;
  const model = resolve();
  if (model && isGrouped(model)) firstModels.set(key, model);
  return model;
}
