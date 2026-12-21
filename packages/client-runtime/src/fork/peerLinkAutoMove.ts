import {
  type EnvironmentId,
  isManagedSettingPath,
  type ManagedPolicySummary,
  type PeerLinkSummary,
  type ServerSettings,
} from "@t3tools/contracts";

/** Why a link's auto-move switch cannot change; each client words it. */
export type PeerLinkAutoMoveLock =
  | { readonly kind: "managed"; readonly organization: string }
  | { readonly kind: "access" }
  | { readonly kind: "permission" };

/**
 * Fork: one linked environment's auto-move switch (`peerLinkAutoMove`). It is on only over a
 * full-access link. A policy lock on the whole map or on this link's entry locks it, as does a
 * link below full access or a connection without settings write access.
 */
export function peerLinkAutoMoveSwitch(input: {
  readonly link: Pick<PeerLinkSummary, "environmentId" | "access">;
  readonly settings: Pick<ServerSettings, "peerLinkAutoMove"> | null | undefined;
  readonly policy: Pick<ManagedPolicySummary, "organization" | "lockedSettings"> | undefined;
  readonly canWrite: boolean;
}): { readonly checked: boolean; readonly lock: PeerLinkAutoMoveLock | null } {
  const fullAccess = input.link.access === "full-access";
  const checked = fullAccess && input.settings?.peerLinkAutoMove[input.link.environmentId] === true;
  const lock: PeerLinkAutoMoveLock | null =
    input.policy !== undefined &&
    isManagedSettingPath(input.policy, `peerLinkAutoMove.${input.link.environmentId}`)
      ? { kind: "managed", organization: input.policy.organization }
      : !fullAccess
        ? { kind: "access" }
        : !input.canWrite || input.settings == null
          ? { kind: "permission" }
          : null;
  return { checked, lock };
}

/** The settings patch that turns one link's auto-move on or off, leaving the others. */
export const peerLinkAutoMovePatch = (link: EnvironmentId, on: boolean) => ({
  peerLinkAutoMove: { [link]: on ? (true as const) : null },
});
