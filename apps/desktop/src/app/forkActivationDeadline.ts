import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";

/** Fork: tells the window when the command stops waiting. It opens nothing after that. */
export function withDeadline(
  request: DesktopAppActivationRequest,
  timeoutMs: number,
): DesktopAppActivationRequest {
  // oxlint-disable-next-line effecttsgo/global-date -- The window compares this with its own clock, outside the Effect runtime.
  return { ...request, expiresAt: Date.now() + timeoutMs };
}
