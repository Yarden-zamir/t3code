/**
 * Fork: the actions for every thread of a sidebar group or tab. An action shows with the number of
 * threads that can take it, and leaves the others alone.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { openRequests } from "@t3tools/client-runtime/fork/openRequests";
import { isThreadUnread } from "@t3tools/client-runtime/fork/threadRules";
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  forkEffectiveSnoozed,
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
} from "@t3tools/client-runtime/state/fork-terminal-threads";
import { canSnooze, hasQueuedTurnStart } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import { part, plural, useGT, useMessages } from "gt-react";

import { readForkThreadMenuState } from "../../hooks/useForkTerminalThreadState";
import { useClientSettings } from "../../hooks/useSettings";
import { startThreadUndoBatch } from "../../hooks/threadUndoBatch";
import { useMarkThreadVisited, useThreadActions } from "../../hooks/useThreadActions";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import type { SidebarThreadSummary } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { hasReadState } from "../../upNext/ignoresRead";
import { goOn, leaveUpNext, readUpNext } from "../../upNext/upNextStore";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { canMarkLatestRunUnread } from "../threadActionMenu.logic";
import { toastManager } from "../ui/toast";
import { runForThreads } from "./bulkThreadRun";
import { withLocalVisit } from "./sidebarTabs.logic";
import { showThreadMenu } from "./threadSkillMenu";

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

const BULK = "bulk:";
const SNOOZE = `${BULK}snooze:`;

/** From this many threads on, a change takes long enough to say so. */
const SHOWS_WORK = 20;

/** These end or cancel the work of a thread, so the server looks for work once more. */
const ONLY_IF_IDLE = { onlyIfIdle: true };
const endsWork = (action: BulkThreadAction) => action === "settle" || action === "archive";
/** An older server drops `onlyIfIdle`, so it would end work that another machine just started. */
const isLookedAtAgain = (thread: SidebarThreadSummary) =>
  appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId)?.environment
    .capabilities.threadOnlyIfIdle === true;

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
  (thread.pendingBackgroundTasks ?? []).length === 0 &&
  openRequests(thread, []).length === 0;

const canBeUnread = (thread: SidebarThreadSummary) =>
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

export function useBulkThreadMenu() {
  const gt = useGT();
  const m = useMessages();
  const actions = useThreadActions();
  const markThreadVisited = useMarkThreadVisited();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  /** Moves the main window on when its thread is one of them, before they leave the list. */
  const leaveIfOpen = (threads: Threads) => {
    const openKey = readUpNext()?.open?.key;
    const keys = new Set(threads.map(upNextThreadKey));
    if (openKey !== undefined && keys.has(openKey)) goOn({ kind: "parked", keys });
  };
  /**
   * Runs `act` for `threads`. With many it shows that it works, because that takes a while. Then it
   * says how many of `total` it left alone: `outdated` ones have a server that cannot look again.
   */
  const run = async (input: {
    readonly action: BulkThreadAction;
    readonly threads: Threads;
    readonly total: number;
    readonly outdated?: number;
    readonly readThreads: () => Threads;
    readonly act: (thread: SidebarThreadSummary) => Promise<AtomCommandResult<unknown, unknown>>;
  }) => {
    const { action, threads, total, outdated = 0 } = input;
    const working =
      threads.length >= SHOWS_WORK
        ? toastManager.add({
            type: "loading",
            title: gt`Changing ${{ total: threads.length }} threads…`,
            timeout: 0,
          })
        : null;
    const stopShowing = () => {
      if (working !== null) toastManager.close(working);
    };
    const batch =
      action === "archive" || action === "settle" || action === "snooze"
        ? startThreadUndoBatch(action, stopShowing)
        : null;
    const { failures, left } = await runForThreads(
      threads,
      async (thread) => {
        // The ones before it took their time, and it can work or ask something by now.
        const now = new Date().toISOString();
        const current = readThreadShell(scopeThreadRef(thread.environmentId, thread.id));
        const isSame =
          current !== null &&
          input
            .readThreads()
            .some((member) => upNextThreadKey(member) === upNextThreadKey(current)) &&
          current.settledOverride === thread.settledOverride &&
          current.snoozedUntil === thread.snoozedUntil;
        if (!isSame || !canTake(action, withVisit(current), now)) return null;
        return batch
          ? batch.send(upNextThreadKey(current), () => input.act(current))
          : input.act(current);
      },
      batch?.isUndone,
    );
    batch?.finish();
    stopShowing();
    const [failure] = failures;
    if (failure !== undefined) {
      toastManager.add({
        type: "error",
        title: gt`${{ failed: failures.length }} of ${{ total }} threads did not change`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(failure), m) ?? gt`An error occurred.`,
      });
    }
    const leftCount = total - threads.length + left;
    if (leftCount === 0 || batch?.isUndone()) return;
    toastManager.add({
      type: "info",
      title: gt`Left ${{ leftCount }} of ${{ total }} threads as they are`,
      description:
        outdated === leftCount
          ? gt`Update T3 Code on their machines to change these threads together.`
          : gt`They have work, ask something or changed meanwhile.`,
    });
  };

  /** Shows the menu. Returns the id of a picked item of `more`, or null. */
  return async <T extends string>(input: {
    readonly threads: Threads;
    /** The threads of the group or tab as they are now, after a question or a load. */
    readonly readThreads: () => Threads;
    readonly actions: ReadonlyArray<BulkThreadAction>;
    /** Loads what the settled group holds beyond `threads`, once an action is picked. */
    readonly loadAll?: () => Promise<{ readonly release: () => void } | null>;
    readonly before?: ReadonlyArray<ContextMenuItem<T>>;
    readonly after?: ReadonlyArray<ContextMenuItem<T>>;
    readonly position: { readonly x: number; readonly y: number };
    readonly source: ContextMenuSource;
  }): Promise<T | null> => {
    const api = readLocalApi();
    if (!api) return null;
    const { loadAll, before = [], after = [] } = input;
    const now = new Date();
    const operable = (threads: Threads) =>
      threads.filter((thread) =>
        readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
      );
    const ableTo = (action: BulkThreadAction, threads: Threads) =>
      operable(threads).filter((thread) =>
        canTake(action, withVisit(thread), new Date().toISOString()),
      );
    /** Those of `threads` that are still in the group. */
    const stillIn = (threads: Threads) => {
      const keys = new Set(threads.map(upNextThreadKey));
      return input.readThreads().filter((thread) => keys.has(upNextThreadKey(thread)));
    };
    const [first] = input.threads;
    // Presets sync across machines, so the ones of the first thread stand for all.
    const presets = first ? resolveSnoozePresets(now, timestampFormat, first.environmentId, m) : [];
    const label: Record<BulkThreadAction, (count: number) => string> = {
      read: (count) => gt`Mark all read (${{ count }})`,
      unread: (count) => gt`Mark all unread (${{ count }})`,
      wake: (count) => gt`Wake all (${{ count }})`,
      wakeUnread: (count) => gt`Wake all and mark unread (${{ count }})`,
      snooze: (count) => gt`Snooze all (${{ count }})`,
      settle: (count) => gt`Settle all (${{ count }})`,
      unsettle: (count) => gt`Un-settle all (${{ count }})`,
      archive: (count) => gt`Archive all (${{ count }})…`,
    };
    const items = input.actions.flatMap((action): ContextMenuItem[] => {
      // More can be on the machines than the sidebar holds, so the number comes with the question.
      if (loadAll) {
        const label = action === "archive" ? gt`Archive all…` : gt`Un-settle all…`;
        return [{ id: `${BULK}${action}`, label }];
      }
      const able = ableTo(action, input.threads);
      if (action === "wakeUnread" && !able.some(canBeUnread)) return [];
      const count = able.length;
      if (count === 0) return [];
      const item = { id: `${BULK}${action}`, label: label[action](count) };
      if (action !== "snooze") return [item];
      const children = [
        ...presets.map(({ id, label, whenLabel }) => ({
          id: `${SNOOZE}${id}`,
          label,
          detail: whenLabel,
        })),
        { id: `${SNOOZE}custom`, label: gt`Custom…`, separatorBefore: presets.length > 0 },
      ];
      return [{ ...item, children }];
    });
    const group = (list: ReadonlyArray<ContextMenuItem>, isFirst: boolean) =>
      list.map((item, index) =>
        index === 0 && !isFirst ? { ...item, separatorBefore: true } : item,
      );
    const picked = await showThreadMenu<string>(
      {
        api,
        // A skill of a settled thread would start it again, which nobody asks of a whole archive.
        threads: loadAll ? [] : operable(input.threads),
        m,
        skillsAt: before.length + items.length,
        group: {
          has: (thread) => stillIn([thread]).length > 0,
          confirmSend: async (name, threads) => {
            const count = threads.length;
            const question = gt`${plural(
              { count },
              {
                one: part`Send ${{ name }} to ${{ count }} thread?`,
                other: part`Send ${{ name }} to ${{ count }} threads?`,
              },
            )}`;
            const detail = gt`Each thread starts a run, or queues it.`;
            return api.dialogs.confirm([question, detail].join("\n"));
          },
        },
      },
      [
        ...before,
        ...group(items, before.length === 0),
        ...group(after, before.length + items.length === 0),
      ],
      input.position,
      input.source,
    );
    if (picked === null) return null;
    if (!picked.startsWith(BULK)) return picked as T;
    const isSnooze = picked.startsWith(SNOOZE);
    const name = isSnooze ? "snooze" : (picked.slice(BULK.length) as BulkThreadAction);
    // The id of a preset can hold a colon.
    const choice = isSnooze ? picked.slice(SNOOZE.length) : "";

    const loading =
      loadAll &&
      toastManager.add({ type: "loading", title: gt`Loading older threads…`, timeout: 0 });
    const loaded = loadAll ? await loadAll() : null;
    if (loading) toastManager.close(loading);
    if (loadAll && loaded === null) return null;
    const change = async (): Promise<null> => {
      const wanted = ableTo(name, loadAll ? input.readThreads() : stillIn(input.threads));
      const asked = endsWork(name) ? wanted.filter(isLookedAtAgain) : wanted;
      const total = wanted.length;
      const outdated = total - asked.length;
      const count = asked.length;
      if (count === 0) {
        toastManager.add({
          type: "info",
          title: gt`No thread can do this now`,
          ...(outdated > 0 && {
            description: gt`Update T3 Code on their machines to change these threads together.`,
          }),
        });
        return null;
      }
      if (name === "archive" || loaded !== null) {
        const question =
          name === "archive"
            ? gt`${plural(
                { count },
                {
                  one: part`Archive ${{ count }} thread?`,
                  other: part`Archive ${{ count }} threads?`,
                },
              )}`
            : gt`${plural(
                { count },
                {
                  one: part`Un-settle ${{ count }} thread?`,
                  other: part`Un-settle ${{ count }} threads?`,
                },
              )}`;
        const detail =
          name === "archive"
            ? gt`They stay in the archive, where you can bring them back.`
            : gt`They come back to the list.`;
        if (!(await api.dialogs.confirm([question, detail].join("\n")))) return null;
      }
      const threads = ableTo(name, stillIn(asked));
      const runAll = (
        action: BulkThreadAction,
        act: Parameters<typeof run>[0]["act"],
        rest = threads,
      ) => run({ action, threads: rest, total, outdated, readThreads: input.readThreads, act });
      const refOf = (thread: SidebarThreadSummary) =>
        scopeThreadRef(thread.environmentId, thread.id);
      switch (name) {
        case "read":
          leaveUpNext(threads.map(upNextThreadKey));
          for (const thread of threads) markThreadVisited(refOf(thread), now.toISOString());
          return null;
        case "unread":
          for (const thread of threads) actions.markThreadUnread(refOf(thread));
          return null;
        case "wake":
          await runAll("wake", (thread) => actions.unsnoozeThread(refOf(thread)));
          return null;
        case "wakeUnread":
          await runAll("wakeUnread", async (thread) => {
            const result = await actions.unsnoozeThread(refOf(thread));
            if (result._tag === "Success" && canBeUnread(thread))
              actions.markThreadUnread(refOf(thread));
            return result;
          });
          return null;
        case "snooze": {
          const until =
            choice === "custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(presets, choice, timestampFormat, asked[0]!.environmentId, m);
          if (!until) return null;
          // The dialog for a time can stay open for long.
          const rest = ableTo("snooze", stillIn(threads));
          leaveIfOpen(rest);
          await runAll(
            "snooze",
            (thread) => actions.snoozeThread(refOf(thread), until.snoozedUntil),
            rest,
          );
          return null;
        }
        case "settle":
          leaveIfOpen(threads);
          await runAll("settle", (thread) => actions.settleThread(refOf(thread), ONLY_IF_IDLE));
          return null;
        case "unsettle":
          await runAll("unsettle", (thread) => actions.unsettleThread(refOf(thread)));
          return null;
        case "archive":
          leaveIfOpen(threads);
          await runAll("archive", (thread) => actions.archiveThread(refOf(thread), ONLY_IF_IDLE));
          return null;
      }
    };
    return change().finally(() => loaded?.release());
  };
}
