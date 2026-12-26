import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { accountGroupOf, isAccount, startSelection } from "@t3tools/shared/forkAccounts";
import { useEffect } from "react";

import { resolveSelectableModelSelection } from "../../lib/modelOptions";
import { type ComposerDraft, updateComposerDraftSettings } from "../../state/use-composer-drafts";

export { startSelection };

/**
 * Fork: the model that a draft holds: a pick, else its first account of a group. With groups, it
 * stays while its account cannot run, and the send says why.
 */
export function heldDraftModel(
  config: ServerConfig | null,
  draft: Pick<ComposerDraft, "modelSelection" | "project">,
  projectId: EnvironmentProject["id"] | null,
): ModelSelection | null {
  const first = draft.project?.firstModel;
  const held = draft.modelSelection ?? first ?? null;
  const usable = resolveSelectableModelSelection(config, held, projectId);
  if (usable !== null || held === first) return usable ?? held;
  // On another machine, a pick can name an account that is not there.
  const isKept =
    held !== null &&
    config?.settings?.instanceRollover?.groups.length &&
    isAccount(held.instanceId, config.settings.providerInstances, config.providers);
  return isKept ? held : null;
}

/** Fork: writes the first account of a group into the draft, so nothing calculates it again. */
export function useKeepFirstAccount(
  config: ServerConfig | null,
  draftKey: string | null,
  draft: ComposerDraft,
  project: EnvironmentProject | null,
  model: ModelSelection | null,
): void {
  const stamp = draft.project;
  const first =
    model !== null &&
    draft.modelSelection === undefined &&
    stamp?.firstModel === undefined &&
    stamp?.environmentId === project?.environmentId &&
    stamp?.projectId === project?.id &&
    accountGroupOf(config?.settings, model.instanceId) !== undefined
      ? model
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the account is known only once the machine's config has arrived, which no handler sees
  useEffect(() => {
    if (draftKey === null || first === null || stamp === undefined) return;
    updateComposerDraftSettings(draftKey, { project: { ...stamp, firstModel: first } });
  }, [draftKey, first, stamp]);
}
