import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";

import { ForkSettingsSlot } from "./ForkSettingsSlot";
import { ForkLinkedEnvironmentRowContext } from "./forkLinkedEnvironmentRowContext";

/** Fork: the fork rows of one linked environment, inside its row of Linked environments. */
export function ForkLinkedEnvironmentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  return (
    <ForkLinkedEnvironmentRowContext value={props}>
      <ForkSettingsSlot place="connections-linked-environments" />
    </ForkLinkedEnvironmentRowContext>
  );
}
