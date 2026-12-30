import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";

const OPEN_WITHIN_MS = 15_000;

/** The broker reports a timeout only after the window can no longer open the project. */
export const BROKER_TIMEOUT_MS = OPEN_WITHIN_MS + 500;

/**
 * Fork: until when the window may open the project. The command names its own limit, which counts
 * when the app read the request late. Command, app and window use the clock of one computer.
 */
export function withDeadline(request: DesktopAppActivationRequest): DesktopAppActivationRequest {
  // oxlint-disable-next-line effecttsgo/global-date -- The window compares this with its own clock, outside the Effect runtime.
  const limit = Date.now() + OPEN_WITHIN_MS;
  return { ...request, expiresAt: Math.min(limit, request.expiresAt ?? limit) };
}
