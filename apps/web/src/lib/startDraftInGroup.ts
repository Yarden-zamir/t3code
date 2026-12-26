import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { isAccount, startSelection } from "@t3tools/shared/forkAccounts";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../state/server";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Fork: moves the first value of a new draft to the account where its group starts. */
export function startDraftInGroup(
  draftId: DraftId,
  { environmentId, projectId }: ScopedProjectRef,
): void {
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(draftId);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (!config?.settings?.instanceRollover?.groups.length) return;
  if (hasExplicitComposerModelSelection(draft)) return;
  const { settings, providers } = config;
  const held = draft?.activeProvider && draft.modelSelectionByProvider[draft.activeProvider];
  const first =
    held && isAccount(held.instanceId, settings.providerInstances, providers)
      ? held
      : resolveProjectDefaultProviderModelSelection(providers, settings, projectId);
  const start = startSelection(config, projectId, first);
  if (start !== first) store.setModelSelection(draftId, start, { replaceOptions: true });
}
