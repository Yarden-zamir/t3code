import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildUpNext,
  isOpenThreadKnown,
  keepNext,
  upNextEvent,
  type UpNextThread,
  upNextThreadKey,
} from "@t3tools/client-runtime/fork/upNext";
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
import type { UpNextMark } from "@t3tools/contracts/forkUpNext";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useState } from "react";

import { observeQuestionHeader, takeNextKey } from "../components/chat/emptyComposerAdvance";
import { filterSidebarThreads } from "../components/filters/sidebarFilters.logic";
import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import { useSidebarFilters } from "../components/sidebar/useSidebarFilters";
import { useSidebarTabStore } from "../components/sidebar/sidebarTabStore";
import { withLocalVisit } from "../components/sidebar/sidebarTabs.logic";
import { sidebarTabRuleContext } from "../components/sidebar/useSidebarTabs";
import { useClientSettings } from "../hooks/useSettings";
import { useSharedPrimarySetting } from "../hooks/useSharedPrimarySetting";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useSidebarProjectGroupSnapshots } from "../hooks/useSidebarProjectGroups";
import { resolveSidebarProjectScope } from "../sidebarProjectGrouping";
import { useDelegatedUnderParent, useProjects } from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { upNextLiveRequestsAtom } from "./liveRequests";
import { observeUpNextInput, publishUpNext, readUpNext, useUpNextStore } from "./upNextStore";

// Streaming ticks do not reach it. It follows recorded opens, because opening a thread on any
// device uses up its mark.
const upNextThreadShellsAtom = quietThreadShellList(
  environmentThreadShells.visibleThreadShellsAtom,
  { followOpens: true },
);

const upNextMarksAtom = Atom.make((get): ReadonlyMap<string, UpNextMark> => {
  const marks = new Map<string, UpNextMark>();
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    for (const [threadId, mark] of Object.entries(config.settings.upNextMarks)) {
      marks.set(`${environmentId}:${threadId}`, mark);
    }
  }
  return marks;
});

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
  if (!enabled) return null;
  const tabId = settings.tabs.some((tab) => tab.id === storedTabId)
    ? storedTabId
    : DEFAULT_SIDEBAR_TAB_ID;
  return {
    tabId,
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
  const marks = useAtomValue(upNextMarksAtom);
  const { value: rules } = useSharedPrimarySetting("upNextRules");
  const tabsMode = useClientSettings((settings) => settings.upNextTabs);
  const left = useUpNextStore((state) => state.left);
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
  const tabIdOf = (thread: UpNextThread) =>
    tabs === null
      ? DEFAULT_SIDEBAR_TAB_ID
      : resolveSidebarThreadTabId(thread, tabs.compiled, context);
  const list = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
    buildUpNext({
      threads,
      marks,
      helpers,
      rules,
      context,
      tabs: tabsMode,
      tabIdOf,
      inOpenTab: (thread) =>
        tabs === null ||
        sidebarTabShowsThread({
          tabId: tabs.tabId,
          thread,
          threadTabId: tabIdOf(thread),
          compiled: tabs.compiled,
          context,
        }),
      openThreadKey: openKey,
    });
  const entries = list(listed.filter(isOnline));
  const offline = list(listed.filter((thread) => !isOnline(thread)));

  // "Kept next" ends when the user opens a thread, puts one on top, or changes the tab or rules.
  const topPlacedAt = Math.max(
    0,
    ...entries.map(({ mark }) =>
      mark?.place === "top" && mark.agent === undefined ? mark.placedAt : 0,
    ),
  );
  const keepFor = JSON.stringify([openKey, tabs?.tabId, tabsMode, rules, topPlacedAt]);
  const [kept, setKept] = useState<{ readonly for: string; readonly key: string | null }>({
    for: keepFor,
    key: null,
  });
  const view = keepNext(entries, kept.for === keepFor ? kept.key : null, left);
  const nextKey = view.next?.key ?? null;
  if (kept.for !== keepFor || kept.key !== nextKey) setKept({ for: keepFor, key: nextKey });

  const [visit, setVisit] = useState({ key: openKey, fromList: false });
  if (visit.key !== openKey) {
    const before = readUpNext()?.view.entries ?? [];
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
  const snapshot = {
    view,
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
    tabNames: tabs?.names ?? NO_NAMES,
    workingCount: listed.filter(
      (thread) => isOnline(thread) && threadRuleRowStatus(thread) === "working",
    ).length,
    offline,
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
      useUpNextStore.setState({ snapshot: null, left: new Map(), stop: null });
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
