import type {
  DesktopAppActivationRequest,
  DesktopAppActivationResponse,
} from "@t3tools/contracts/desktopAppActivation";

import {
  type DesktopAppActivationDependencies,
  handleDesktopAppActivationRequest,
} from "./desktopAppActivation";
import { isGivenUp, untilCancelled } from "./forkDesktopAppActivation";

/** Fork: opens the folder of a request, unless its command stops waiting before that. */
export async function openWorkspaceUntilCancelled(
  request: DesktopAppActivationRequest,
  signal: AbortSignal | undefined,
  dependencies: DesktopAppActivationDependencies,
): Promise<DesktopAppActivationResponse> {
  const response = await handleDesktopAppActivationRequest(
    request,
    untilCancelled(request, signal, dependencies),
  );
  if (response.ok || !isGivenUp(request, signal)) return response;
  return {
    ...response,
    code: "request-timeout",
    message:
      // oxlint-disable-next-line t3code/no-untranslated-copy -- For logs: the command prints its own text.
      "T3 Code was too slow to open the project. It may already be in the list. Run the command again.",
  };
}
