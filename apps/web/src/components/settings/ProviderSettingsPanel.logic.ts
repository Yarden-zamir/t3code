import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectProviderInstanceOverride,
  ProjectSettingsOverrides,
  ServerSettings,
} from "@t3tools/contracts/settings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

/** Row id of the project idle compaction select, so the thread's Usage row can link to it. */
export const PROJECT_IDLE_COMPACTION_ROW_ID = "project-compact-idle-threads";

/**
 * Fork: `buildProviderInstanceOverridePatch` for any override field, such as `idleCompaction`.
 * Sends providerInstances even when empty; omission preserves the stored map for older clients.
 */
export function buildProviderInstanceFieldOverridePatch<
  K extends keyof ProjectProviderInstanceOverride,
>(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  field: K,
  value: ProjectProviderInstanceOverride[K] | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const { [field]: _previous, ...kept }: ProjectProviderInstanceOverride =
      instances[instanceId] ?? {};
    const instance: ProjectProviderInstanceOverride =
      value === undefined ? kept : { ...kept, [field]: value };
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];

    const { providerInstances: _omit, ...rest } = current ?? {};
    const nextEntry: ProjectSettingsOverrides = { ...rest, providerInstances: instances };
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : nextEntry;
  }
  return patch;
}
