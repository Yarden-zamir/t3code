import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ServerConfig } from "@t3tools/contracts/server";
import { accountGroupOf } from "@t3tools/shared/forkAccounts";

import { defaultNewThreadModel, newChatDraftAtom, updateNewChat } from "./newChat.ts";
import { readPreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";

/** Fork: writes the first account of a group into the draft, so nothing calculates it again. */
export function keepFirstAccount(config: ServerConfig | null, project: EnvironmentProject): void {
  const draft = appAtomRegistry.get(newChatDraftAtom);
  if (draft?.projectId !== project.id || draft.environmentId !== project.environmentId) return;
  if (draft.firstModel) return;
  const firstModel = defaultNewThreadModel(config, project, readPreferences().lastModelSelection);
  if (firstModel && accountGroupOf(config?.settings, firstModel.instanceId))
    updateNewChat({ firstModel });
}
