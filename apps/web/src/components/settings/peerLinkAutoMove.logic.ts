import {
  type EnvironmentId,
  isManagedSettingPath,
  type ManagedPolicySummary,
} from "@t3tools/contracts";

/**
 * Fork: the organization whose policy locks auto-move for one link, if any. A lock on the whole
 * `peerLinkAutoMove` map or on this link's own entry counts; one on another link does not.
 */
export const peerLinkAutoMoveManagedBy = (
  policy: Pick<ManagedPolicySummary, "organization" | "lockedSettings"> | undefined,
  linkEnvironmentId: EnvironmentId,
) =>
  policy !== undefined && isManagedSettingPath(policy, `peerLinkAutoMove.${linkEnvironmentId}`)
    ? policy.organization
    : undefined;
