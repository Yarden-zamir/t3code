/** Fork: works out what Up next holds right now, from what a client knows. The client publishes it. */
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UpNextRules, UpNextTabs } from "@t3tools/contracts/forkUpNext";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { scopeThreadRef } from "../environment/scoped.ts";
import { forkEffectiveSnoozed } from "../state/forkTerminalThreads.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { LiveRequest } from "./openRequests.ts";
import { type ThreadRuleContext, threadRuleRowStatus } from "./threadRules.ts";
import {
  buildUpNext,
  isOpenThreadKnown,
  upNextEvent,
  type UpNextThread,
  upNextThreadKey,
} from "./upNext.ts";
import type { UpNextSnapshot } from "./upNextState.ts";

/** The helper threads that ask through a listed thread. The shells say which threads have some. */
export const createUpNextHelpersAtom = (threads: {
  readonly shellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly childThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
}) =>
  Atom.make((get): ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>> => {
    const helpers = new Map<string, ReadonlyArray<EnvironmentThreadShell>>();
    for (const thread of get(threads.shellsAtom)) {
      if (thread.pendingSubagentRequest == null) continue;
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      helpers.set(upNextThreadKey(thread), get(threads.childThreadInputsAtom(ref)));
    }
    return helpers;
  });

export function buildUpNextSnapshot<Draft extends string = never>(input: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  /** The shells that the list of the client may show, also the ones of offline machines. */
  readonly listed: ReadonlyArray<EnvironmentThreadShell>;
  readonly isOnline: (thread: EnvironmentThreadShell) => boolean;
  readonly helpers: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  readonly drafts: ReadonlySet<string>;
  readonly queued: ReadonlySet<string>;
  readonly ignoresRead: boolean;
  readonly pinnedFirst: boolean;
  readonly rules: UpNextRules;
  readonly context: ThreadRuleContext;
  readonly tabs: UpNextTabs;
  readonly tabNames: ReadonlyMap<string, string>;
  readonly tabIdOf: (thread: UpNextThread) => string;
  readonly inOpenTab: (thread: EnvironmentThreadShell) => boolean;
  readonly route: ScopedThreadRef | Draft | null;
  readonly routeKey: string | null;
  /** The listed thread of the route: the thread itself, or the one that stands for a helper. */
  readonly openKey: string | null;
  /** Whether the open thread was in the list when it was opened. */
  readonly fromList: boolean;
  /** What the transcript of the route shows. Null while it loads. */
  readonly live: ReadonlyArray<LiveRequest> | null;
  /** The connection of the machine of the route. */
  readonly phase: EnvironmentConnectionPhase | null;
  readonly machines: ReadonlyArray<{ readonly environmentId: string; readonly label: string }>;
  readonly projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly id: string;
    readonly title: string;
  }>;
  readonly navigate: (ref: ScopedThreadRef) => void;
}): UpNextSnapshot<Draft> {
  const { shells, listed, isOnline, helpers, drafts, context, openKey, live, tabs } = input;
  const { ignoresRead, pinnedFirst, inOpenTab, tabIdOf } = input;
  const list = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
    buildUpNext({ ...input, threads });
  const waiting = list(listed.filter(isOnline));
  const offline = list(listed.filter((thread) => !isOnline(thread))).filter(
    ({ key }) => key !== openKey,
  );
  // The open thread and its request count also when a filter hides it from the list.
  const threads = new Map(shells.map((thread) => [upNextThreadKey(thread), thread]));
  const openThread = openKey === null ? undefined : threads.get(openKey);
  const openHelpers = (openKey === null ? null : helpers.get(openKey)) ?? [];
  const event = openThread && upNextEvent(openThread, openHelpers, context.now, live ?? []);
  const inPlay = new Set(
    listed
      .filter(
        (thread) =>
          thread.settledOverride !== "settled" &&
          !forkEffectiveSnoozed(thread, { now: context.now }),
      )
      .map(upNextThreadKey),
  );
  // Opening a finished thread can end its wait. A question and an unsent message stay.
  const openStays =
    event?.waitsFor != null ||
    (ignoresRead && openThread !== undefined) ||
    (openKey !== null && drafts.has(openKey))
      ? openKey
      : null;
  return {
    entries: waiting.filter(({ key }) => key !== openKey),
    waiting: waiting.flatMap(({ key }) => (key !== openKey || key === openStays ? key : [])),
    tabs,
    routeKey: input.routeKey,
    route: input.route,
    open:
      openThread === undefined || event === undefined
        ? null
        : {
            key: upNextThreadKey(openThread),
            thread: openThread,
            waitsFor: event.waitsFor,
            event: event.id,
            fromList: input.fromList,
          },
    isKnown:
      input.route === null ||
      typeof input.route === "string" ||
      isOpenThreadKnown({
        isListed: openThread !== undefined,
        isLoaded: live !== null,
        phase: input.phase,
      }),
    threads,
    // Without "read" no card stays behind dimmed: a thread is in the list or in its group.
    isListed: (key) => !ignoresRead && inPlay.has(key),
    isInOpenTab: (key) => {
      const thread = threads.get(key);
      return tabs === "all" || thread === undefined || inOpenTab(thread);
    },
    canQueue: (key) => {
      const thread = threads.get(key);
      return (
        key !== openKey &&
        inPlay.has(key) &&
        thread != null &&
        thread.archivedAt === null &&
        isOnline(thread)
      );
    },
    pinned: new Set(
      pinnedFirst
        ? shells.flatMap((thread) => (thread.pinnedAt == null ? [] : upNextThreadKey(thread)))
        : [],
    ),
    groupOf: (key) => {
      const thread = threads.get(key);
      return !thread || tabs === "all" || inOpenTab(thread) ? "" : tabIdOf(thread);
    },
    // One list for all tabs has another order than one that starts with the open tab.
    rules: JSON.stringify([input.rules, ignoresRead, pinnedFirst, tabs === "all"]),
    tabNames: input.tabNames,
    workingCount: listed.filter(
      (thread) => isOnline(thread) && threadRuleRowStatus(thread) === "working",
    ).length,
    offline,
    now: context.now,
    names: new Map<string, string>([
      ...input.machines.map((machine) => [machine.environmentId, machine.label] as const),
      ...input.projects.map(
        (project) => [`${project.environmentId}:${project.id}`, project.title] as const,
      ),
    ]),
    navigate: input.navigate,
  };
}
