import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";

import {
  type DesktopAppActivationDependencies,
  handleDesktopAppActivationRequest,
} from "./desktopAppActivation";
import { untilCancelled } from "./forkDesktopAppActivation";

/** Fork: opens the folder of a request, unless its command stops waiting before that. */
export const openWorkspaceUntilCancelled = (
  request: DesktopAppActivationRequest,
  signal: AbortSignal | undefined,
  dependencies: DesktopAppActivationDependencies,
) => handleDesktopAppActivationRequest(request, untilCancelled(request, signal, dependencies));
