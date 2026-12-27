import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { UpNextLiveRequest } from "@t3tools/client-runtime/fork/upNext";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadDetails, environmentThreadShells } from "../state/threads";

const NO_REQUESTS: ReadonlyArray<UpNextLiveRequest> = [];

/**
 * Fork: the requests that the transcripts of the open thread show, before or after the thread list
 * knows them: its own, its guest messages, and approvals of its helper threads. The chat already
 * loads these transcripts. The array stays the same while streaming changes nothing in it.
 */
const liveRequestsAtomFamily = Atom.family((key: string) => {
  const ref = parseScopedThreadKey(key);
  let previous = NO_REQUESTS;
  return Atom.make((get) => {
    if (ref === null) return NO_REQUESTS;
    const helpers = get(environmentThreadShells.childThreadInputsAtom(ref))
      .filter((helper) => helper.hasPendingApprovals)
      .map((helper) => scopeThreadRef(helper.environmentId, helper.id));
    const next = [ref, ...helpers].flatMap((threadRef) => {
      const thread = Option.getOrNull(get(environmentThreadDetails.stateAtom(threadRef)).data);
      if (thread === null) return [];
      const guest = threadRef === ref ? (thread.thread.guestShare?.messages ?? []) : [];
      return [
        ...thread.runtimeRequests.map(({ id, status, kind, createdAt }) => ({
          id: id as string,
          at: DateTime.toEpochMillis(createdAt),
          isOpen: status === "pending" && kind !== "auth_refresh",
        })),
        ...guest.map(({ id, status, submittedAt }) => ({
          id: id as string,
          at: Date.parse(submittedAt),
          isOpen: status === "pending",
        })),
      ];
    });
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

export const upNextLiveRequestsAtom = (threadKey: string | null) =>
  liveRequestsAtomFamily(threadKey ?? "");
