import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../../serverSettings.ts";
import * as PeerLinks from "../PeerLinks.ts";

/** Where the user turns auto-move on, for refusals an agent passes on. */
const WHERE = "Settings > Connections > Linked environments";

/**
 * Fork: why the user's consent no longer lets an agent move a thread to `environmentId`
 * unasked, or undefined while it does: the link has full access and `peerLinkAutoMove` (which
 * a managed policy can lock) is on for it. Checked when the agent asks and again before a move
 * sends anything, since either can change while a turn runs or the server restarts.
 */
export const autoMoveConsentRefusal = Effect.fn("AutoMoveConsent.refusal")(function* (
  environmentId: EnvironmentId,
) {
  const links = yield* PeerLinks.PeerLinks;
  if (links.disabled !== undefined) return links.disabled;
  const link = yield* links.get(environmentId).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
  if (link === undefined) return "That environment is not linked anymore.";
  if (link.access !== "full-access") {
    return `The link to ${link.label} has ${link.access} access. Moving without asking needs a full-access link.`;
  }
  // Without settings to read, auto-move stays off.
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const enabled =
    Option.isSome(settings) &&
    (yield* settings.value.getSettings.pipe(
      Effect.map((current) => current.peerLinkAutoMove[environmentId] === true),
      Effect.orElseSucceed(() => false),
    ));
  return enabled
    ? undefined
    : `Auto-move is off for ${link.label}. The user can turn it on in ${WHERE}.`;
});
