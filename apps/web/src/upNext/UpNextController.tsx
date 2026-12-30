import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildUpNext,
  isOpenThreadKnown,
  upNextEvent,
  type UpNextThread,
  upNextThreadKey,
} from "@t3tools/client-runtime/fork/upNext";
import { NEW_ROUND } from "@t3tools/client-runtime/fork/upNextRound";
import { forkEffectiveSnoozed } from "@t3tools/client-runtime/state/fork-terminal-threads";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { threadRuleRowStatus } from "@t3tools/client-runtime/fork/threadRules";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  resolveSidebarThreadTabId,
  sidebarDefaultTabName,
  sidebarTabShowsThread,
} from "@t3tools/client-runtime/state/sidebarTabs";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  quietThreadShellList,
  resolveListedAncestorThreadRef,
} from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { observeQuestionHeader, takeNextKey } from "../components/chat/emptyComposerAdvance";
import { filterSidebarThreads } from "../components/filters/sidebarFilters.logic";
import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import { useSidebarFilters } from "../components/sidebar/useSidebarFilters";
import { useSidebarTabStore } from "../components/sidebar/sidebarTabStore";
import { withLocalVisit } from "../components/sidebar/sidebarTabs.logic";
import { sidebarTabRuleContext } from "../components/sidebar/useSidebarTabs";
import { useUnsentDraftKeysStore } from "../composerDraftStore";
import { useClientSettings } from "../hooks/useSettings";
import { useSharedPrimarySetting } from "../hooks/useSharedPrimarySetting";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useSidebarProjectGroupSnapshots } from "../hooks/useSidebarProjectGroups";
import { resolveSidebarProjectScope } from "../sidebarProjectGrouping";
import { useDelegatedUnderParent, useProjects } from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { environmentThreadShells } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { upNextLiveRequestsAtom } from "./liveRequests";
import { observeUpNextInput, publishUpNext, readUpNext, useUpNextStore } from "./upNextStore";

// Streaming ticks do not reach it.
const upNextThreadShellsAtom = quietThreadShellList(
  environmentThreadShells.visibleThreadShellsAtom,
);

/** The helper threads that ask through a listed thread. The shells say which threads have some. */
const upNextHelpersAtom = Atom.make((get) => {
  const helpers = new Map<string, ReadonlyArray<EnvironmentThreadShell>>();
  for (const thread of get(upNextThreadShellsAtom)) {
    if (thread.pendingSubagentRequest == null) continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    helpers.set(upNextThreadKey(thread), get(environmentThreadShells.childThreadInputsAtom(ref)));
  }
  return helpers;
});

/** The threads that the sidebar may list: its filters and project scope apply here too. */
function useListedThreads(shells: ReadonlyArray<EnvironmentThreadShell>) {
  const excludedIds = useUiStateStore((store) => store.sidebarExcludedEnvironmentIds);
  const excluded = new Set(excludedIds);
  const { unsortedProjectGroups, projectGroups } = useSidebarProjectGroupSnapshots(excluded);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const filters = useSidebarFilters({
    unsortedProjectGroups,
    projectGroups,
    projectGroupingSettings,
    threads: shells,
  });
  const scopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const scopeOperator = useUiStateStore((store) => store.sidebarProjectScopeOperator);
  const delegatedUnderParent = useDelegatedUnderParent();
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const scopedProjectKeys =
    scopeOperator === "is"
      ? resolveSidebarProjectScope({
          groups: filters.visibleProjectGroups,
          keys: scopeKeys,
          settings: projectGroupingSettings,
          canClearMissingScope: true,
        }).scopedProjectKeys
      : null;
  return filterVisibleThreadListThreads(
    filterSidebarThreads(
      shells.filter((thread) => !excluded.has(thread.environmentId)),
      filters.listFilter.projectKeys,
      filters.listFilter.filters,
    ),
    { scopedProjectKeys, delegatedUnderParent },
  ).map((thread) => withLocalVisit(thread, localVisits[upNextThreadKey(thread)]));
}

/** The tab of each thread, and whether the open tab shows it. */
function useTabs() {
  const enabled = useClientSettings((settings) => settings.sidebarTabsEnabled);
  const { value: settings } = useSharedPrimarySetting("sidebarTabs");
  const storedTabId = useSidebarTabStore((store) => store.tabId);
  const held = useSidebarTabStore((store) => store.held);
  if (!enabled) return null;
  const tabId = settings.tabs.some((tab) => tab.id === storedTabId)
    ? storedTabId
    : DEFAULT_SIDEBAR_TAB_ID;
  return {
    tabId,
    heldKey: held?.phase === "held" && held.tabId === tabId ? held.threadKey : null,
    compiled: compileSidebarTabs(settings),
    names: new Map([
      [DEFAULT_SIDEBAR_TAB_ID, sidebarDefaultTabName(settings)],
      ...settings.tabs.map((tab) => [tab.id, tab.name] as const),
    ]),
  };
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NO_PHASE_ATOM = Atom.make(null);

function ActiveUpNextController() {
  const shells = useAtomValue(upNextThreadShellsAtom);
  const { value: rules } = useSharedPrimarySetting("upNextRules");
  const tabsMode = useClientSettings((settings) => settings.upNextTabs);
  const ignoresRead = useClientSettings((settings) => settings.upNextIgnoresRead);
  const pinnedFirst = useClientSettings((settings) => settings.upNextPinnedFirst);
  const machines = useEnvironmentIdentities();
  const connected = new Set(useConnectedEnvironmentIds());
  const isOnline = (thread: EnvironmentThreadShell) => connected.has(thread.environmentId);
  const projects = useProjects();
  const listed = useListedThreads(shells);
  const tabs = useTabs();
  const context = sidebarTabRuleContext(projects, useSnoozeWakeClock(listed));
  const navigate = useNavigate();

  // A Settings or Usage page keeps the thread behind it open.
  const target = useShownThreadRouteTarget().shownTarget;
  const routeRef = target?.kind === "server" ? target.threadRef : null;
  const draftId = target?.kind === "draft" ? target.draftId : null;
  const routeKey = routeRef === null ? draftId : scopedThreadKey(routeRef);
  const openKey =
    routeRef === null ? null : scopedThreadKey(resolveListedAncestorThreadRef(routeRef, shells));

  const helpers = useAtomValue(upNextHelpersAtom);
  const phase = useAtomValue(
    routeRef === null
      ? NO_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(routeRef.environmentId),
  );
  const live = useAtomValue(upNextLiveRequestsAtom(routeRef === null ? null : routeKey));
  const drafts = useUnsentDraftKeysStore((state) => state.keys);
  const queued = useUpNextStore((state) => state.queued);
  const tabIdOf = (thread: UpNextThread) =>
    tabs === null
      ? DEFAULT_SIDEBAR_TAB_ID
      : resolveSidebarThreadTabId(thread, tabs.compiled, context);
  const inOpenTab = (thread: EnvironmentThreadShell) =>
    tabs === null ||
    tabs.heldKey === upNextThreadKey(thread) ||
    sidebarTabShowsThread({
      tabId: tabs.tabId,
      thread,
      threadTabId: tabIdOf(thread),
      compiled: tabs.compiled,
      context,
    });
  const list = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
    buildUpNext({
      threads,
      helpers,
      drafts,
      queued,
      ignoresRead,
      pinnedFirst,
      rules,
      context,
      tabs: tabsMode,
      tabIdOf,
      inOpenTab,
    });
  const waiting = list(listed.filter(isOnline));
  const entries = waiting.filter(({ key }) => key !== openKey);
  const offline = list(listed.filter((thread) => !isOnline(thread))).filter(
    ({ key }) => key !== openKey,
  );

  const [visit, setVisit] = useState({ key: openKey, fromList: false });
  if (visit.key !== openKey) {
    const before = readUpNext()?.entries ?? [];
    setVisit({ key: openKey, fromList: before.some((entry) => entry.key === openKey) });
  }

  // The open thread and its request count also when a filter hides it from the list.
  const threads = new Map(shells.map((thread) => [upNextThreadKey(thread), thread]));
  const openThread = openKey === null ? undefined : threads.get(openKey);
  const openHelpers = (openKey === null ? null : helpers.get(openKey)) ?? [];
  const event = openThread && upNextEvent(openThread, openHelpers, context.now, live ?? []);
  const open = openThread && {
    key: upNextThreadKey(openThread),
    thread: openThread,
    waitsFor: event!.waitsFor,
    event: event!.id,
    fromList: visit.key === openKey && visit.fromList,
  };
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
  const snapshot = {
    entries,
    waiting: waiting.flatMap(({ key }) => (key !== openKey || key === openStays ? key : [])),
    tabs: tabsMode,
    routeKey,
    route: routeRef ?? draftId,
    open: open ?? null,
    isKnown:
      routeRef === null ||
      isOpenThreadKnown({
        isListed: open !== undefined,
        isLoaded: live !== null,
        phase: phase ?? null,
      }),
    threads,
    // Without "read" no card stays behind dimmed: a thread is in the list or in its group.
    isListed: (key: string) => !ignoresRead && inPlay.has(key),
    isInOpenTab: (key: string) => {
      const thread = threads.get(key);
      return tabsMode === "all" || thread === undefined || inOpenTab(thread);
    },
    canQueue: (key: string) => {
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
    groupOf: (key: string) => {
      const thread = threads.get(key);
      return !thread || tabsMode === "all" || inOpenTab(thread) ? "" : tabIdOf(thread);
    },
    // One list for all tabs has another order than one that starts with the open tab.
    rules: JSON.stringify([rules, ignoresRead, pinnedFirst, tabsMode === "all"]),
    tabNames: tabs?.names ?? NO_NAMES,
    workingCount: listed.filter(
      (thread) => isOnline(thread) && threadRuleRowStatus(thread) === "working",
    ).length,
    offline,
    now: context.now,
    names: new Map<string, string>([
      ...machines.map((machine) => [machine.environmentId, machine.label] as const),
      ...projects.map(
        (project) => [`${project.environmentId}:${project.id}`, project.title] as const,
      ),
    ]),
    navigate: (ref: ReturnType<typeof scopeThreadRef>) =>
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the list to the store that the key handlers read outside React
  useEffect(() => publishUpNext(snapshot), [snapshot]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches window keys before the composer, and empties the store when the setting goes off
  useEffect(() => {
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    for (const type of ["keydown", "pointerdown"] as const) {
      window.addEventListener(type, observeUpNextInput, options);
      window.addEventListener(type, observeQuestionHeader, options);
    }
    window.addEventListener("keyup", observeUpNextInput, options);
    window.addEventListener("keydown", takeNextKey, options);
    return () => {
      abort.abort();
      useUpNextStore.setState({
        snapshot: null,
        round: NEW_ROUND,
        queued: new Set(),
        stop: null,
        passingDraft: null,
      });
    };
  }, []);
  return null;
}

/** Fork: works out the Up next list for this window while the setting is on. It shows nothing. */
export function UpNextController() {
  return useClientSettings((settings) => settings.upNextEnabled) ? (
    <ActiveUpNextController />
  ) : null;
}
