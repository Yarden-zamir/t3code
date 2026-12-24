import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectProviderInstanceOverride,
  ProjectSettingsOverrides,
  ServerSettings,
} from "@t3tools/contracts/settings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export interface ProviderEnvironmentOptionLike {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly pinned?: boolean;
}

export function compareProviderEnvironmentBaseOrder(
  left: ProviderEnvironmentOptionLike,
  right: ProviderEnvironmentOptionLike,
  primaryEnvironmentId: EnvironmentId | null,
): number {
  const leftIsPrimary = left.environmentId === primaryEnvironmentId;
  const rightIsPrimary = right.environmentId === primaryEnvironmentId;
  if (leftIsPrimary !== rightIsPrimary) {
    return leftIsPrimary ? -1 : 1;
  }
  return (
    left.label.localeCompare(right.label) ||
    String(left.environmentId).localeCompare(String(right.environmentId))
  );
}

export function buildProviderEnvironmentOptions<T extends ProviderEnvironmentOptionLike>(
  environments: ReadonlyArray<T>,
  primaryEnvironmentId: EnvironmentId | null,
  environmentIds?: readonly EnvironmentId[],
): ReadonlyArray<T> {
  const allowed = environmentIds ? new Set(environmentIds) : null;
  return environments
    .filter((environment) => !allowed || allowed.has(environment.environmentId))
    .toSorted((left, right) => {
      const leftPinned = left.pinned === true;
      const rightPinned = right.pinned === true;
      if (leftPinned !== rightPinned) {
        return leftPinned ? -1 : 1;
      }
      return compareProviderEnvironmentBaseOrder(left, right, primaryEnvironmentId);
    });
}

export function resolveSelectedProviderEnvironmentId(
  environments: ReadonlyArray<ProviderEnvironmentOptionLike>,
  selectedEnvironmentId: EnvironmentId | null,
  primaryEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  if (
    selectedEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === selectedEnvironmentId)
  ) {
    return selectedEnvironmentId;
  }
  if (
    primaryEnvironmentId !== null &&
    environments.some((environment) => environment.environmentId === primaryEnvironmentId)
  ) {
    return primaryEnvironmentId;
  }
  return (
    environments.toSorted((left, right) =>
      compareProviderEnvironmentBaseOrder(left, right, primaryEnvironmentId),
    )[0]?.environmentId ?? null
  );
}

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
