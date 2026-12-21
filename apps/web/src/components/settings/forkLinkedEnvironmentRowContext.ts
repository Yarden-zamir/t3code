import type { EnvironmentId, PeerLinkSummary } from "@t3tools/contracts";
import { createContext } from "react";

/** Fork: the link a row of Linked environments shows, for the fork rows in that row. */
export const ForkLinkedEnvironmentRowContext = createContext<{
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
} | null>(null);
