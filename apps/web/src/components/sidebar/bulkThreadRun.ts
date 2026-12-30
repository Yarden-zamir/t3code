/** Fork: runs an action for many threads, and says why it left some of them alone. */
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import {
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_NOT_IDLE_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

/** Enough for each machine to be quick, and few enough that it keeps answering everything else. */
const PARALLEL = 4;
/** A machine that gives no answer for this long is not asked again. */
export const MACHINE_ANSWERS_WITHIN_MS = 15_000;

/** `unknown`: it was sent, and the answer is still open. The others did not change. */
export type LeftReason = "busy" | "changed" | "unreachable" | "outdated" | "unknown";
export interface LeftThread<T> {
  readonly thread: T;
  readonly why: LeftReason | { readonly error: unknown };
}

type Result = AtomCommandResult<unknown, unknown>;

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);
const isUnreachable = Schema.is(
  Schema.Union([EnvironmentRpcUnavailableError, EnvironmentAuthorizationError]),
);

function whyLeft(result: Result): LeftThread<unknown>["why"] | null {
  if (result._tag === "Success") return null;
  if (isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result)) return "unknown";
  const error = squashAtomCommandFailure(result);
  if (isDispatchError(error) && error.code === THREAD_NOT_IDLE_CODE) return "busy";
  if (isDispatchError(error) && error.code === THREAD_GUARD_UNSUPPORTED_CODE) return "outdated";
  return isUnreachable(error) ? "unreachable" : { error };
}

const withinBound = (answer: Promise<Result>) => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, MACHINE_ANSWERS_WITHIN_MS, null);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

/**
 * `act` looks at the thread as it is right then, and sends the change or says why it does not.
 * Each machine has its own turn, so a silent one holds up no other. Once `isStopped`, nothing more
 * is sent.
 */
export async function runForThreads<T extends { readonly environmentId: string }>(
  threads: ReadonlyArray<T>,
  act: (thread: T) => Promise<Result> | LeftReason,
  isStopped: () => boolean = () => false,
): Promise<ReadonlyArray<LeftThread<T>>> {
  const left: LeftThread<T>[] = [];
  const askMachine = async (environmentId: string) => {
    const rest = threads.filter((thread) => thread.environmentId === environmentId).values();
    let isSilent = false;
    const work = async () => {
      for (const thread of rest) {
        if (isStopped()) return;
        const sent = isSilent ? "unreachable" : act(thread);
        if (typeof sent === "string") {
          left.push({ thread, why: sent });
          continue;
        }
        const result = await withinBound(sent);
        isSilent ||= result === null;
        const why = result === null ? "unknown" : whyLeft(result);
        if (why !== null) left.push({ thread, why });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
  };
  await Promise.all([...new Set(threads.map((thread) => thread.environmentId))].map(askMachine));
  return left;
}
