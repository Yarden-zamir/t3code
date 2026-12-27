/** Fork: what is open for the user in a thread, for Up next. */
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "../state/models.ts";

/** The first one is the most important: it decides the label, the icon and whether snooze works. */
const REQUEST_KINDS = ["approval", "input", "action", "guest"] as const;
export type OpenRequestKind = (typeof REQUEST_KINDS)[number];

export interface OpenRequest {
  readonly id: string;
  /** Epoch milliseconds, or null when the thread list does not say it. */
  readonly at: number | null;
  readonly kind: OpenRequestKind;
}

/** What a loaded transcript says about one request. It also knows the ones that were answered. */
export interface LiveRequest extends OpenRequest {
  readonly isOpen: boolean;
}

type AskingThread = Pick<EnvironmentThreadShell, "id" | "pendingBackgroundTasks"> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
};

/** The kind of a runtime request, or null for one that asks nothing. As `requestOf` in the shell. */
export const runtimeRequestKind = (kind: string): OpenRequestKind | null =>
  kind === "auth_refresh" ? null : kind === "user_input" ? "input" : "approval";

/** The tasks that only the user can finish, such as a login. */
export const taskRequests = ({
  id,
  pendingBackgroundTasks,
}: Pick<AskingThread, "id" | "pendingBackgroundTasks">): ReadonlyArray<OpenRequest> =>
  (pendingBackgroundTasks ?? []).flatMap((task) => {
    if (task.needsUserAction !== true) return [];
    const since = task.needsUserActionAt ?? "";
    const at = Date.parse(since);
    return {
      id: `action:${id}:${task.taskId}:${since}`,
      at: Number.isNaN(at) ? null : at,
      kind: "action" as const,
    };
  });

/**
 * What the thread list shows of one thread. It names one request, which can be a secret or link
 * card, and every task that waits for the user, such as a login.
 */
function listedRequests(thread: AskingThread): ReadonlyArray<OpenRequest> {
  const request = thread.source.pendingRuntimeRequest;
  const kind = request === null ? null : runtimeRequestKind(request.kind);
  return [
    ...(request === null || kind === null
      ? []
      : [{ id: request.id, at: DateTime.toEpochMillis(request.createdAt), kind }]),
    ...taskRequests(thread),
  ];
}

export const sameListedRequests = (left: AskingThread, right: AskingThread) =>
  JSON.stringify(listedRequests(left)) === JSON.stringify(listedRequests(right));

/**
 * Every request that is open in a thread: its own, those of its helper threads, and messages of a
 * guest. `live` is what the loaded transcripts of the open thread show: either side can know a
 * request first, and an answered one is closed as soon as a transcript shows it.
 */
export function openRequests(
  thread: AskingThread &
    Pick<EnvironmentThreadShell, "pendingSubagentRequest" | "pendingGuestMessageCount">,
  helpers: ReadonlyArray<AskingThread>,
  live: ReadonlyArray<LiveRequest> = [],
): ReadonlyArray<OpenRequest> {
  const closed = new Set(live.flatMap(({ id, isOpen }) => (isOpen ? [] : [id])));
  const requests: OpenRequest[] = [thread, ...helpers]
    .flatMap(listedRequests)
    .filter(({ id }) => !closed.has(id));
  if (thread.pendingSubagentRequest != null && helpers.length === 0) {
    const kind = thread.pendingSubagentRequest === "approval" ? "approval" : "input";
    requests.push({ id: "helper", at: null, kind });
  }
  // The list only counts these. Their ids are known while the thread is open.
  for (let n = 1; n <= (thread.pendingGuestMessageCount ?? 0); n += 1) {
    requests.push({ id: `guest:${n}`, at: null, kind: "guest" });
  }
  for (const { id, at, kind, isOpen } of live) if (isOpen) requests.push({ id, at, kind });
  return [...new Map(requests.map((request) => [request.id, request])).values()];
}

export const strongestRequestKind = (requests: ReadonlyArray<OpenRequest>) =>
  REQUEST_KINDS.find((kind) => requests.some((request) => request.kind === kind)) ?? null;

// Marks keep request ids, and settings go to every client whole. A part of an id is not unique.
export const requestDigest = (id: string) => canonicalJsonDigest(id);
