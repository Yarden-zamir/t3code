import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_OUTCOME_UNKNOWN_CODE } from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

export const readThreadTitle = async (ref: ScopedThreadRef) =>
  (await import("./entities")).readThreadShell(ref)?.title;

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

/**
 * Fork: a change that got no answer did not fail, so no caller may say that it did. This says what
 * is known, once for every caller, and hands them an interrupt, which they pass over in silence. An
 * action on many threads has a notice of its own (`ThreadUndo.ownedBy`), so it gets the answer.
 */
export async function sayUnknownOutcome<A, E>(
  answer: Promise<AtomCommandResult<A, E>>,
  target: { readonly environmentId: EnvironmentId; readonly input?: unknown },
  titleOf: (ref: ScopedThreadRef) => string | undefined | Promise<string | undefined>,
  m: MessageResolver,
): Promise<AtomCommandResult<A, E>> {
  if (ThreadUndo.currentOwner() !== undefined) return answer;
  const result = await answer;
  // The stand-ins of some tests answer nothing.
  if (result?._tag !== "Failure") return result;
  const error = squashAtomCommandFailure(result);
  if (!isDispatchError(error) || error.code !== THREAD_OUTCOME_UNKNOWN_CODE) return result;
  const { threadId } = target.input as { readonly threadId: ThreadId };
  // Loaded here, so that the state modules do not load the app for a notice that is rare.
  const { stackedThreadToast, toastManager } = await import("../components/ui/toast");
  const title = await titleOf({ environmentId: target.environmentId, threadId });
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title:
        title === undefined
          ? m(msg("No answer for a thread"))
          : m(msg`No answer for “${{ title }}”`),
      description: m(msg("The machine did not answer. The change may still have happened.")),
    }),
  );
  return AsyncResult.failure(Cause.interrupt());
}
