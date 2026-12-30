/** Fork: the one path for an action on several threads, in Up next and in the normal sidebar. */
import { parseScopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { openRequests } from "@t3tools/client-runtime/fork/openRequests";
import { isThreadUnread } from "@t3tools/client-runtime/fork/threadRules";
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  forkEffectiveSnoozed,
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import { canSnooze, hasQueuedTurnStart } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OnlyIfIdle } from "@t3tools/contracts/forkOnlyIfIdle";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react";

import { showThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { ThreadUndoBatch } from "../../hooks/threadUndoBatch";
import type { MessageResolver } from "../../i18n/messages";
import { readForkThreadMenuState } from "../../hooks/useForkTerminalThreadState";
import { readThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { hasReadState } from "../../upNext/ignoresRead";
import { canMarkLatestRunUnread } from "../threadActionMenu.logic";
import { toastManager } from "../ui/toast";
import {
  type LeftReason,
  type LeftThread,
  leftToSay,
  runForThreads,
  whyLeft,
} from "./bulkThreadRun";
import { withLocalVisit } from "./sidebarTabs.logic";

export type BulkThreadAction =
  | "read"
  | "unread"
  | "wake"
  | "wakeUnread"
  | "snooze"
  | "settle"
  | "unsettle"
  | "archive";

type Threads = ReadonlyArray<SidebarThreadSummary>;
type Result = AtomCommandResult<unknown, unknown>;

/** Settle and archive end or cancel the work of a thread, so its server looks for work once more. */
export const ONLY_IF_IDLE: OnlyIfIdle = { onlyIfIdle: true };

/** From this many threads on, a change without a notice of its own takes long enough to say so. */
const SHOWS_WORK = 20;
const NAMED = 3;

/** The server ends or cancels the work of a thread that leaves the list, so it must have none. */
const isIdle = (thread: SidebarThreadSummary, now: string) =>
  // As the row says it, so work on another machine and a refused permission count too.
  ["ready", "failed", "limited"].includes(
    terminalThreadRowStatus(
      resolveThreadListRowStatus(thread),
      terminalThreadStatusLabel(thread.terminal, thread.lastVisitedAt),
    ),
  ) &&
  !hasQueuedTurnStart(thread, { now }) &&
  // Stop holds the queued messages back, and then the thread looks as if it has none.
  thread.source.handoffBlocked !== true &&
  // It goes on by itself after the usage limit of its last run.
  !(
    thread.limitRecovery?.autoResume === true &&
    thread.limitRecovery.runId === thread.latestRun?.runId
  ) &&
  (thread.pendingBackgroundTasks ?? []).length === 0 &&
  openRequests(thread, []).length === 0;

export const canBeUnread = (thread: SidebarThreadSummary) =>
  canMarkLatestRunUnread(thread.latestRun, thread.source) &&
  threadRuntimeCanArchive(thread.runtime) &&
  readForkThreadMenuState(thread).markUnread;

/** Whether an action for many leaves this thread alone or not. */
export function canTake(
  action: BulkThreadAction,
  thread: SidebarThreadSummary,
  now: string,
): boolean {
  switch (action) {
    case "read":
      return isThreadUnread(thread) && hasReadState();
    case "unread":
      return canBeUnread(thread) && !isThreadUnread(thread);
    // One without a result of its own only wakes.
    case "wakeUnread":
    case "wake":
      return forkEffectiveSnoozed(thread, { now });
    case "unsettle":
      return thread.settledOverride === "settled";
    case "snooze":
      return canSnooze(thread, { now });
    case "settle":
      return isIdle(thread, now) && thread.settledOverride !== "settled";
    case "archive":
      return isIdle(thread, now) && readForkThreadMenuState(thread).archiveBlock === null;
  }
}

/** The visit that the row reads, also on servers that keep none. */
const withVisit = (thread: SidebarThreadSummary) =>
  withLocalVisit(
    thread,
    useUiStateStore.getState().threadLastVisitedAtById[upNextThreadKey(thread)],
  );

export const canOperate = ({ environmentId }: SidebarThreadSummary) =>
  readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

/** Those of `threads` that can take the action now. */
export const ableTo = (action: BulkThreadAction, threads: Threads) =>
  threads.filter(
    (thread) => canOperate(thread) && canTake(action, withVisit(thread), new Date().toISOString()),
  );

/**
 * Whether the thread is as the action left it, with nothing newer that an Undo would replace. Null
 * is one that is not in the list, which only an archive explains.
 */
export function isAsLeft(
  action: BulkThreadAction,
  thread: SidebarThreadSummary | null,
  snoozedUntil: string | undefined,
): boolean {
  if (action === "archive") return thread === null || thread.archivedAt !== null;
  if (thread === null || thread.archivedAt !== null) return false;
  return action === "snooze"
    ? Date.parse(thread.snoozedUntil ?? "") === Date.parse(snoozedUntil ?? "") &&
        thread.settledOverride !== "settled"
    : thread.settledOverride === "settled" && thread.snoozedUntil === null && !thread.pinnedAt;
}

/** The group action says why a thread stayed, so its row says nothing. */
const SAID_ALREADY: Result = AsyncResult.failure(Cause.interrupt());

const NOTICES = { archive: "Archived", settle: "Settled", snooze: "Snoozed" } as const;

/** A thread that is there already is not one that the action leaves alone. */
const isThere = (action: BulkThreadAction, thread: SidebarThreadSummary) =>
  action === "settle" && thread.settledOverride === "settled";

type Left = ReadonlyArray<LeftThread<SidebarThreadSummary>>;

/** Up to three names for each reason, and what is known about them. */
function reasonLines(
  left: Left,
  m: MessageResolver,
  reasonOf: Partial<Record<LeftReason, string>>,
): string {
  const byReason = Map.groupBy(left, ({ why }) => (typeof why === "object" ? "failed" : why));
  return [...byReason]
    .map(([why, threads]) => {
      const names = threads.slice(0, NAMED).map(({ thread }) => thread.title);
      const more = threads.length - names.length;
      const [{ why: first }] = threads as [Left[number]];
      const reason =
        why === "failed"
          ? thrownErrorMessage(typeof first === "object" ? first.error : null, m)
          : m(reasonOf[why] ?? "");
      return `${names.join(", ")}${more > 0 ? ` +${more}` : ""}: ${reason || m(msg("An error occurred."))}`;
    })
    .join("\n");
}

const MAY_STILL: Partial<Record<BulkThreadAction, string>> = {
  archive: msg("Their machine did not answer. They may still be archived."),
  settle: msg("Their machine did not answer. They may still be settled."),
  snooze: msg("Their machine did not answer. They may still be snoozed."),
};

const LEFT_REASONS: Record<Exclude<LeftReason, "unknown">, string> = {
  busy: msg("They have work or ask something."),
  changed: msg("They changed or left the group."),
  unreachable: msg("Their machine cannot be reached or changed from here."),
  outdated: msg("Their machine needs a newer T3 Code for this."),
  openCommand: msg(
    "A command may still be waiting in their terminal. Close or restart that terminal to include them.",
  ),
  customShell: msg(
    "Their terminal uses a custom shell, so T3 Code cannot see whether something runs.",
  ),
};

/** What the action did not change, and why. */
export function leftNotice(
  action: BulkThreadAction,
  left: Left,
  total: number,
  m: MessageResolver,
) {
  const unknown = left.filter(({ why }) => why === "unknown").length;
  const leftCount = left.length - unknown;
  return {
    type: left.some(({ why }) => typeof why === "object") ? ("error" as const) : ("info" as const),
    title:
      unknown === 0
        ? m(msg`Left ${{ leftCount }} of ${{ total }} threads as they are`)
        : leftCount === 0
          ? m(msg`No answer for ${{ unknown }} of ${{ total }} threads`)
          : m(
              msg`Left ${{ leftCount }} of ${{ total }} threads as they are, ${{ unknown }} unknown`,
            ),
    description: reasonLines(left, m, {
      ...LEFT_REASONS,
      unknown: MAY_STILL[action] ?? msg("Their machine did not answer. They may still change."),
    }),
  };
}

/** What an Undo did not take back. It can have done a part, so it says nothing about the state. */
export const undoNotice = (left: Left, m: MessageResolver) => ({
  type: "info" as const,
  title: m(msg("Undo did not finish")),
  description: reasonLines(left, m, {
    changed: msg("They changed again since."),
    unknown: msg("Their machine did not answer."),
  }),
});

export function useGroupThreadAction() {
  const gt = useGT();
  const m = useMessages();

  /**
   * `group` is what the user saw, and `asked` the ones of it that the user agreed to. Right before
   * each one goes out, `isMember` says whether it is still in the group.
   */
  return async (input: {
    readonly action: BulkThreadAction;
    readonly group: Threads;
    readonly asked: Threads;
    readonly isMember: (thread: SidebarThreadSummary) => boolean;
    readonly act: (thread: SidebarThreadSummary) => Promise<Result>;
    /** The time that a snooze sets. */
    readonly snoozedUntil?: string;
  }) => {
    const { action, asked, act } = input;
    const group = input.group.filter((thread) => !isThere(action, thread));
    /** What Undo did not take back, or cannot know. All of one moment go into one notice. */
    const kept: LeftThread<SidebarThreadSummary>[] = [];
    const keep = (threadKey: string, why: "changed" | "unknown") => {
      const thread = group.find((member) => upNextThreadKey(member) === threadKey);
      if (thread && kept.push({ thread, why }) === 1)
        queueMicrotask(() => toastManager.add(undoNotice(kept.splice(0), m)));
      return SAID_ALREADY;
    };
    const askedKeys = new Set(asked.map(upNextThreadKey));
    const batch =
      asked.length > 0 && (action === "archive" || action === "settle" || action === "snooze")
        ? new ThreadUndoBatch(
            NOTICES[action],
            asked.length,
            async (threadKey, undo) => {
              const ref = parseScopedThreadKey(threadKey);
              // It changed again since, for example on another machine.
              if (!isAsLeft(action, ref && readThreadShell(ref), input.snoozedUntil))
                return keep(threadKey, "changed");
              const result = await ThreadUndo.ownedBy(askedKeys, undo);
              return result._tag !== "Refused" && whyLeft(result) === "unknown"
                ? keep(threadKey, "unknown")
                : result;
            },
            showThreadUndoNotice,
          )
        : null;
    const working =
      batch === null && asked.length >= SHOWS_WORK
        ? toastManager.add({
            type: "loading",
            title: gt`Changing ${{ total: asked.length }} threads…`,
            timeout: 0,
          })
        : null;
    const left = await runForThreads(
      group,
      (thread) => {
        const key = upNextThreadKey(thread);
        const current = readThreadShell(scopeThreadRef(thread.environmentId, thread.id));
        if (
          current === null ||
          !input.isMember(current) ||
          current.settledOverride !== thread.settledOverride ||
          current.snoozedUntil !== thread.snoozedUntil
        )
          return "changed";
        if (!canOperate(current)) return "unreachable";
        // One that had work when the user was asked stays, also when that has ended by now.
        if (!askedKeys.has(key) || ableTo(action, [current]).length === 0) return "busy";
        return batch
          ? batch.send(() => act(current))
          : ThreadUndo.ownedBy(askedKeys, () => act(current));
      },
      () => batch?.isUndone === true,
    );
    batch?.close();
    if (working !== null) toastManager.close(working);
    const said = leftToSay(left, batch?.isUndone === true);
    if (said.length > 0) toastManager.add(leftNotice(action, said, group.length, m));
  };
}

export type SettledTogether = ReturnType<ReturnType<typeof settleTogether>>;

/**
 * Settle for several threads of the normal sidebar. It returns the answer for each thread. It does
 * so also when only one of them is left by now: `isGroup` is what the user chose.
 */
export const settleTogether =
  (
    runGroup: ReturnType<typeof useGroupThreadAction>,
    settleThread: (ref: ScopedThreadRef, options: OnlyIfIdle) => Promise<Result>,
  ) =>
  (threads: ReadonlyArray<SidebarThreadSummary | undefined>, isGroup = threads.length > 1) => {
    if (!isGroup) return undefined;
    const group = threads.filter((thread) => thread !== undefined);
    const answers = new Map(
      group.map((thread) => [upNextThreadKey(thread), Promise.withResolvers<Result>()]),
    );
    void runGroup({
      action: "settle",
      group,
      asked: ableTo("settle", group),
      isMember: () => true,
      act: async (thread) => {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        const result = await settleThread(ref, ONLY_IF_IDLE);
        answers
          .get(upNextThreadKey(thread))
          ?.resolve(result._tag === "Success" ? result : SAID_ALREADY);
        return result;
      },
    }).finally(() => {
      for (const { resolve } of answers.values()) resolve(SAID_ALREADY);
    });
    // Also for a thread that is gone by now: nothing of a group settles without the guard.
    return async (threadKey: string) => (await answers.get(threadKey)?.promise) ?? SAID_ALREADY;
  };

export const useSettleTogether = (settleThread: Parameters<typeof settleTogether>[1]) =>
  settleTogether(useGroupThreadAction(), settleThread);
