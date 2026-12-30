/** Fork: runs an action for many threads, a few at a time, and leaves the ones alone that changed. */
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { THREAD_NOT_IDLE_CODE } from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";

/** Enough to be quick, and few enough that a machine keeps answering everything else. */
const PARALLEL = 6;

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

type Result = AtomCommandResult<unknown, unknown>;
type Failure = Extract<Result, { _tag: "Failure" }>;

/** The server looked again and found work that this client did not know of. */
const isNotIdle = (failure: Failure) => {
  const error = squashAtomCommandFailure(failure);
  return isDispatchError(error) && error.code === THREAD_NOT_IDLE_CODE;
};

/**
 * `act` returns null for a thread that it leaves alone. `left` also counts the ones that a server
 * refused because they have work. Once `isStopped`, it sends nothing more and counts nothing.
 */
export async function runForThreads<T>(
  threads: ReadonlyArray<T>,
  act: (thread: T) => Promise<Result | null>,
  isStopped: () => boolean = () => false,
): Promise<{ readonly failures: ReadonlyArray<Failure>; readonly left: number }> {
  const failures: Failure[] = [];
  let left = 0;
  const rest = threads.values();
  const work = async () => {
    while (!isStopped()) {
      const { done, value } = rest.next();
      if (done) return;
      const result = await act(value);
      if (result === null || (result._tag === "Failure" && isNotIdle(result))) left += 1;
      else if (result._tag === "Failure") failures.push(result);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  return { failures, left };
}
