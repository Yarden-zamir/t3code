/** Fork: what the open-workspace request and its answer hold beyond upstream. All of it is optional. */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

// A checkout of the project to start the new thread in, for example a sibling
// worktree that an outside picker chose. Without it the thread uses the project's defaults.
export const DesktopAppActivationCheckout = Schema.Struct({
  worktreePath: TrimmedNonEmptyString,
  branch: Schema.NullOr(TrimmedNonEmptyString),
});
export type DesktopAppActivationCheckout = typeof DesktopAppActivationCheckout.Type;

// The Git repository of the opened path, so that the app can use a project that it already
// has at any checkout of it. `workspaceRoot` and `checkout` are what to open without one.
const DesktopAppActivationRepository = Schema.Struct({
  // The path itself, and the root of its checkout. A link can give that one two names.
  openedPaths: Schema.Array(TrimmedNonEmptyString),
  // Absent for a folder beside the checkouts.
  openedCheckout: Schema.optionalKey(DesktopAppActivationCheckout),
  checkouts: Schema.Array(TrimmedNonEmptyString),
});

export const forkActivationRequestFields = {
  checkout: Schema.optionalKey(DesktopAppActivationCheckout),
  repository: Schema.optionalKey(DesktopAppActivationRepository),
  // Milliseconds since the epoch. The command gives up soon after, so nothing may open then.
  expiresAt: Schema.optionalKey(Schema.Number),
};

/** From the desktop app to its window: the command of this request stopped waiting. */
export interface DesktopAppActivationCancel {
  readonly type: "cancel";
  readonly requestId: string;
}

export const forkActivationSuccessFields = {
  // The folder of the new thread. An app that does not know `checkout` leaves this out, so the
  // command cannot say that the worktree was opened.
  openedPath: Schema.optionalKey(TrimmedNonEmptyString),
};
