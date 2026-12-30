/**
 * Fork: the actions for every thread of a sidebar group or tab. An action shows with the number of
 * threads that can take it, and leaves the others alone.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { upNextThreadKey } from "@t3tools/client-runtime/fork/upNext";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import { part, plural, useGT, useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { useMarkThreadVisited, useThreadActions } from "../../hooks/useThreadActions";
import { readLocalApi } from "../../localApi";
import type { SidebarThreadSummary } from "../../types";
import { goOn, leaveUpNext, readUpNext } from "../../upNext/upNextStore";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { toastManager } from "../ui/toast";
import {
  ableTo,
  type BulkThreadAction,
  canBeUnread,
  canOperate,
  ONLY_IF_IDLE,
  useGroupThreadAction,
} from "./groupThreadAction";
import { showThreadMenu } from "./threadSkillMenu";

type Threads = ReadonlyArray<SidebarThreadSummary>;
type GroupAct = Parameters<ReturnType<typeof useGroupThreadAction>>[0]["act"];

const BULK = "bulk:";
const SNOOZE = `${BULK}snooze:`;

export function useBulkThreadMenu() {
  const gt = useGT();
  const m = useMessages();
  const actions = useThreadActions();
  const runGroup = useGroupThreadAction();
  const markThreadVisited = useMarkThreadVisited();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

  /** Moves the main window on when its thread is one of them, before they leave the list. */
  const leaveIfOpen = (threads: Threads) => {
    const openKey = readUpNext()?.open?.key;
    const keys = new Set(threads.map(upNextThreadKey));
    if (openKey !== undefined && keys.has(openKey)) goOn({ kind: "parked", keys });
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
        threads: loadAll ? [] : input.threads.filter(canOperate),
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
      // All that the user saw: the ones that cannot take the action are named at the end.
      const group = loadAll ? input.readThreads() : input.threads;
      const able = ableTo(name, stillIn(group));
      const count = able.length;
      if (count > 0 && (name === "archive" || loaded !== null)) {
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
      const threads = ableTo(name, stillIn(able));
      const run = (
        action: BulkThreadAction,
        act: GroupAct,
        asked = threads,
        snoozedUntil?: string,
      ) =>
        runGroup({
          action,
          group,
          asked,
          isMember: (thread) => stillIn([thread]).length > 0,
          act,
          ...(snoozedUntil !== undefined && { snoozedUntil }),
        });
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
          await run("wake", (thread) => actions.unsnoozeThread(refOf(thread)));
          return null;
        case "wakeUnread":
          await run("wakeUnread", async (thread) => {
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
              : pickSnoozePreset(presets, choice, timestampFormat, group[0]!.environmentId, m);
          if (!until) return null;
          // The dialog for a time can stay open for long.
          const rest = ableTo("snooze", stillIn(threads));
          leaveIfOpen(rest);
          await run(
            "snooze",
            (thread) => actions.snoozeThread(refOf(thread), until.snoozedUntil),
            rest,
            until.snoozedUntil,
          );
          return null;
        }
        case "settle":
          leaveIfOpen(threads);
          await run("settle", (thread) => actions.settleThread(refOf(thread), ONLY_IF_IDLE));
          return null;
        case "unsettle":
          await run("unsettle", (thread) => actions.unsettleThread(refOf(thread)));
          return null;
        case "archive":
          leaveIfOpen(threads);
          await run("archive", (thread) => actions.archiveThread(refOf(thread), ONLY_IF_IDLE));
          return null;
      }
    };
    return change().finally(() => loaded?.release());
  };
}
