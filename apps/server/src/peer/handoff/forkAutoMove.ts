import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadHandoffInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { fencingLinkOrigin } from "../../mcp/linkOrigin.ts";
import {
  assertSendableThread,
  type Caller,
  loadCaller,
  unavailable,
} from "../../mcp/threadAccess.ts";
import * as PeerLinks from "../PeerLinks.ts";
import { autoMoveConsentRefusal } from "./autoMoveConsent.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

/**
 * Fork: agent auto-move. Why `t3_thread_handoff` must ask with a card instead of moving a thread
 * over `environmentId` itself, or undefined when it may. It may only for an agent that runs here
 * for this machine's user (not for a link, a delegating environment or an outside client), in
 * full access, over a reachable full-access link the user marked auto-move (`autoMoveConsent`).
 */
const autoMoveRefusal = Effect.fn("ForkAutoMove.refusal")(function* (
  caller: Caller,
  environmentId: EnvironmentId | undefined,
) {
  if (caller.scope.thread === undefined || caller.caller === undefined) {
    return "Only an agent running in a T3 thread here can move threads without asking.";
  }
  if (
    caller.scope.client !== undefined ||
    fencingLinkOrigin(caller) !== undefined ||
    caller.caller.linkOrigin !== undefined ||
    caller.caller.delegatedFrom != null
  ) {
    return "Work that another environment or an outside client started cannot move threads without asking.";
  }
  if (caller.limits.runtimeMode !== "full-access" || caller.limits.interactionMode !== "default") {
    return "Only a thread in Full access can move threads without asking.";
  }
  if (environmentId === undefined) {
    return "Name the linked environment in `environmentId` to move without asking.";
  }
  const links = yield* PeerLinks.PeerLinks;
  if (links.disabled === undefined) {
    const answers = yield* links.resolve(environmentId).pipe(Effect.option);
    if (answers._tag === "None") {
      return "That linked environment is not answering right now, or it is not linked.";
    }
  }
  return yield* autoMoveConsentRefusal(environmentId);
});

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * Fork: `t3_thread_handoff` with auto-move. Moves the thread when the link allows it, refuses what
 * only auto-move can do, and is undefined when the call should ask with a card as upstream does.
 */
export const autoMoveHandoff = Effect.fn("ForkAutoMove.handoff")(function* (
  input: OrchestratorMcpThreadHandoffInput,
) {
  const caller = yield* loadCaller();
  const self = caller.scope.thread?.threadId;
  const other = input.threadId !== undefined && input.threadId !== self;
  if (input.startContinuation === false && input.continuationPrompt?.trim()) {
    return yield* invalid(
      "Pass either `continuationPrompt` or `startContinuation: false`, not both.",
    );
  }
  const refusal = yield* autoMoveRefusal(caller, input.environmentId);
  if (refusal !== undefined) {
    if (other) return yield* invalid(`Moving another thread needs auto-move. ${refusal}`);
    if (input.startContinuation === false) {
      return yield* invalid(
        `\`startContinuation: false\` needs auto-move: a move the user accepts continues there. ${refusal}`,
      );
    }
    return undefined;
  }
  const threadId = input.threadId ?? self;
  if (threadId === undefined || input.environmentId === undefined) return undefined;
  const target = yield* caller.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (target === null || target.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The thread was not found.",
    });
  }
  // A provider's own subagent takes no messages, so it cannot continue there either.
  if (other) yield* assertSendableThread(target, self);
  // A settled thread stays settled there unless the caller asks it to continue.
  const startContinuation =
    input.startContinuation ??
    !(input.continuationPrompt === undefined && target.settledOverride === "settled");
  const threadHandoff = yield* ThreadHandoff.ThreadHandoff;
  const { handoff, runId } = yield* threadHandoff
    .autoMove({
      threadId,
      environmentId: input.environmentId,
      projectId: input.projectId,
      continuationPrompt: input.continuationPrompt,
      startContinuation,
      waitForTurn: !other,
    })
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code:
              error.reason === "not_found"
                ? "thread_not_found"
                : error.reason === "refused" || error.reason === "project_required"
                  ? "invalid_request"
                  : "orchestration_error",
            message: error.message,
          }),
      ),
    );
  if (handoff.state === "failed") return yield* invalid(handoff.lastError);
  const moved = {
    environmentId: handoff.environmentId,
    label: handoff.label,
    targetThreadId: threadId,
  };
  if (handoff.state === "departed") {
    return {
      ...moved,
      state: "departed" as const,
      movedThreadId: handoff.threadId,
      runId: runId ?? null,
      message: `Moved to ${handoff.label}${
        runId === null || runId === undefined ? ", idle." : "; its agent continues there."
      }${other ? "" : " This thread only reads here now: end your turn."}`,
    };
  }
  return {
    ...moved,
    state: handoff.state,
    message:
      handoff.state === "pending"
        ? `This thread moves to ${handoff.label} when this turn ends. End your turn now. A message before then keeps it here.`
        : `The move to ${handoff.label} is under way.`,
  };
});
