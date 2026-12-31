import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { parseScopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { deriveThreadPendingBackgroundTasks } from "../state/threadExecution.ts";
import type { createEnvironmentThreadDetailAtoms } from "../state/threads.ts";
import { type LiveRequest, runtimeRequestKind, taskRequests } from "./openRequests.ts";

const NO_REQUESTS: ReadonlyArray<LiveRequest> = [];

type Transcript = Pick<
  OrchestrationV2ThreadProjection,
  "runtimeRequests" | "turnItems" | "runs" | "messages"
>;

const LIVE_RUNS: ReadonlySet<string> = new Set(["preparing", "starting", "running", "waiting"]);

/**
 * The secret and link cards, by the rules of `waitsOnUser` on the server: a secret card waits while
 * its run does, and a link card until the user writes or a later run completes. A waiting card that
 * these rules end here says nothing, because the server knows more about silent runs.
 */
function cardRequests({ turnItems, runs, messages }: Transcript): LiveRequest[] {
  const cards = turnItems.filter(
    ({ type }) => type === "secret_request" || type === "link_request",
  );
  if (cards.length === 0) return [];
  const latest = (times: ReadonlyArray<DateTime.Utc>) =>
    Math.max(0, ...times.map(DateTime.toEpochMillis));
  const movedOnAt = latest([
    ...messages.flatMap(({ role, createdBy, scheduledTaskId, updatedAt }) =>
      role === "user" && createdBy === "user" && scheduledTaskId === undefined ? [updatedAt] : [],
    ),
    ...runs.flatMap(({ status, requestedAt }) => (status === "completed" ? [requestedAt] : [])),
  ]);
  return cards.flatMap((card) => {
    const at = DateTime.toEpochMillis(card.startedAt ?? card.updatedAt);
    const isWaiting = card.status === "waiting";
    const isOpen =
      card.nodeId !== null &&
      (card.type === "link_request"
        ? movedOnAt <= at
        : runs.some(({ id, status }) => id === card.runId && LIVE_RUNS.has(status)));
    if (isWaiting && !isOpen) return [];
    return { id: card.id as string, at, kind: "input" as const, isOpen: isWaiting };
  });
}

function transcriptRequests(thread: Transcript): LiveRequest[] {
  return [
    ...thread.runtimeRequests.flatMap(({ id, status, kind: type, createdAt }) => {
      const kind = runtimeRequestKind(type);
      const at = DateTime.toEpochMillis(createdAt);
      return kind === null ? [] : { id: id as string, at, kind, isOpen: status === "pending" };
    }),
    ...cardRequests(thread),
  ];
}

/**
 * Fork: the requests that the transcripts of the open thread show, before or after the thread list
 * knows them: its own, its guest messages, and approvals of its helper threads. The chat already
 * loads these transcripts. Null while its own still loads. The array stays the same while streaming
 * changes nothing in it.
 */
export function createUpNextLiveRequests(threads: {
  readonly stateAtom: ReturnType<typeof createEnvironmentThreadDetailAtoms>["stateAtom"];
  readonly childThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
}) {
  const family = Atom.family((key: string) => {
    const ref = parseScopedThreadKey(key);
    let previous = NO_REQUESTS;
    return Atom.make((get) => {
      if (ref === null) return NO_REQUESTS;
      const { data, error, status } = get(threads.stateAtom(ref));
      if (Option.isNone(data)) {
        return Option.isSome(error) || status === "deleted" ? NO_REQUESTS : null;
      }
      const helpers = get(threads.childThreadInputsAtom(ref)).flatMap((helper) => {
        if (!helper.hasPendingApprovals) return [];
        const helperRef = scopeThreadRef(helper.environmentId, helper.id);
        return Option.toArray(get(threads.stateAtom(helperRef)).data);
      });
      // The list hides the background tasks of a thread while a run works. The chat shows them.
      const tasks = deriveThreadPendingBackgroundTasks(data.value);
      const next = [
        ...taskRequests({ id: ref.threadId, pendingBackgroundTasks: tasks }).map((request) => ({
          ...request,
          isOpen: true,
        })),
        ...[data.value, ...helpers].flatMap(transcriptRequests),
        ...(data.value.thread.guestShare?.messages ?? []).map((message) => ({
          id: message.id as string,
          at: Date.parse(message.submittedAt),
          kind: "guest" as const,
          isOpen: message.status === "pending",
        })),
      ];
      const isSame =
        next.length === previous.length &&
        next.every(({ id, isOpen }, index) => {
          const before = previous[index]!;
          return before.id === id && before.isOpen === isOpen;
        });
      if (!isSame) previous = next;
      return previous;
    }).pipe(Atom.setIdleTTL(0));
  });

  return (threadKey: string | null) => family(threadKey ?? "");
}
