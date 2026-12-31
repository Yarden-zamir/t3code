/**
 * Fork: the threads that the Chats list may show, for the sidebar tabs and Up next. Nothing here is
 * worked out until one of them is on.
 */
import { buildThreadRuleContext } from "@t3tools/client-runtime/fork/threadRules";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  filterVisibleThreadListThreads,
  nextSnoozeWakeAfter,
} from "@t3tools/client-runtime/state/thread-list";
import { quietThreadShellList } from "@t3tools/client-runtime/state/threads";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "./environments.ts";
import { preferencesAtom } from "./preferences.ts";
import { environmentProjects, environmentThreadShells } from "./threads.ts";

const filtersAtom = Atom.map(preferencesAtom, (value) => value.threadListFilters);
const groupingModeAtom = Atom.map(preferencesAtom, (value) => value.projectGroupingMode);

// Streaming ticks do not reach it.
export const listShellsAtom = quietThreadShellList(environmentThreadShells.visibleThreadShellsAtom);

const MAX_WAIT_MS = 3_600_000;
/** Moves on when a snoozed thread wakes. */
const listClockAtom = Atom.make((get) => {
  const now = Date.now();
  const wakesAt = nextSnoozeWakeAfter(get(listShellsAtom), now);
  if (wakesAt !== null) {
    const timer = setTimeout(() => get.refreshSelf(), Math.min(wakesAt - now + 1, MAX_WAIT_MS));
    get.addFinalizer(() => clearTimeout(timer));
  }
  return new Date(now).toISOString();
});

/** What thread rules read beside the thread. */
export const threadRuleContextAtom = Atom.make((get) =>
  buildThreadRuleContext(get(environmentProjects.projectsAtom), get(listClockAtom)),
);

/** The machine and project filters of the Chats list apply here too, as on the desktop. */
export const listedThreadsAtom = Atom.make((get) => {
  const saved = get(filtersAtom);
  const enabled = enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom));
  const environmentId =
    saved.environmentId !== null && [...enabled].includes(saved.environmentId)
      ? saved.environmentId
      : null;
  const projectGroupingMode = get(groupingModeAtom);
  const projects = saved.projectKey === null ? null : get(environmentProjects.projectsAtom);
  const scope =
    projects === null
      ? null
      : resolveHomeProjectFilterScope(
          buildHomeProjectScopes({ projects, environmentId, projectGroupingMode }),
          projects,
          { selectedProjectKey: saved.projectKey, projectGroupingMode },
        );
  return filterVisibleThreadListThreads(get(listShellsAtom), {
    environmentId,
    scopedProjectKeys:
      scope === null
        ? null
        : new Set(scope.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`)),
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
  });
});
