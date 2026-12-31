/**
 * Fork: Up next on the phone. While the setting is on, this works out the list from the threads that
 * every machine sends anyway and publishes it to `upNextAtom`. The Chats list, the line above the
 * composer and a send read it from there. The order and the rules are the ones of the desktop.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createFirstJoinedMachine,
  type MachineAnswer,
  sharedSettingsToApply,
} from "@t3tools/client-runtime/fork/sharedClientSettings";
import { openTabShowsThread } from "@t3tools/client-runtime/fork/sidebarTabView";
import { createUpNextLiveRequests } from "@t3tools/client-runtime/fork/upNextLiveRequests";
import {
  buildUpNextSnapshot,
  createUpNextHelpersAtom,
} from "@t3tools/client-runtime/fork/upNextSnapshot";
import {
  createUpNext,
  EMPTY_UP_NEXT,
  type UpNextSnapshot,
  type UpNextState,
} from "@t3tools/client-runtime/fork/upNextState";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  compileSidebarTabs,
  resolveSidebarThreadTabId,
} from "@t3tools/client-runtime/state/sidebarTabs";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SettingValues } from "@t3tools/contracts/machineMap";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import {
  activeNavigationRouteAtom,
  openAppLink,
  openNewChatWithDraft,
} from "../../navigation/rootNavigation.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { draftAttachmentKeysAtom } from "../../state/composerAttachments.ts";
import { composerDraftsAtom, isEmptyComposerDraft } from "../../state/composerDrafts.ts";
import { environmentCatalog } from "../../state/environments.ts";
import {
  listedThreadsAtom,
  listShellsAtom,
  threadRuleContextAtom,
} from "../../state/forkListedThreads.ts";
import {
  installSidebarTabs,
  openSidebarTabAtom,
  sidebarTabsAtom,
} from "../../state/forkSidebarTabs.ts";
import { sharedUpNextSettings } from "../../state/forkUpNextPreferences.ts";
import { beginNewChat } from "../../state/newChat.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  shownConnectionPhaseAtom,
} from "../../state/threads.ts";

export const upNextAtom = Atom.make<UpNextState>(EMPTY_UP_NEXT).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:fork:up-next"),
);

export const upNextEnabledAtom = Atom.map(preferencesAtom, (value) => value.upNextEnabled);
const ignoresReadAtom = Atom.map(preferencesAtom, (value) => value.upNextIgnoresRead);
const pinnedFirstAtom = Atom.map(preferencesAtom, (value) => value.upNextPinnedFirst);
const tabsModeAtom = Atom.map(preferencesAtom, (value) => value.upNextTabs);

export const upNext = createUpNext({
  store: {
    getState: () => appAtomRegistry.get(upNextAtom),
    setState: (patch) => appAtomRegistry.update(upNextAtom, (state) => ({ ...state, ...patch })),
  },
  hasDraft: (key) => appAtomRegistry.get(draftKeysAtom).has(key),
  openNewThread: () => {
    beginNewChat();
    openNewChatWithDraft();
  },
});

const sameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((key) => right.has(key));

/**
 * The threads with an unsent message on this phone. Typing on in one changes nothing here. Files
 * that are on their way out are no draft, although the saved draft still names them.
 */
const draftKeysAtom = Atom.make((get): ReadonlySet<string> => {
  const files = new Set(get(draftAttachmentKeysAtom));
  const drafts = get(composerDraftsAtom);
  return new Set(
    [...new Set([...Object.keys(drafts), ...files])].filter(
      (key) =>
        drafts[key]?.newChat === undefined &&
        (files.has(key) || !isEmptyComposerDraft(drafts[key])),
    ),
  );
}).pipe(Atom.withEquality(sameSet));

const helpersAtom = createUpNextHelpersAtom({
  shellsAtom: listShellsAtom,
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
});
const liveRequestsAtom = createUpNextLiveRequests({
  stateAtom: environmentThreadDetails.stateAtom,
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
});

type SharedSettings = Pick<ServerSettings, "sidebarTabs" | "upNextRules"> | null;
/** kitshn gives every machine the same rules, so the first one that answered decides. */
const sharedSettingsAtom = Atom.make((get): SharedSettings => {
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (settings) return settings;
  }
  return null;
}).pipe(
  Atom.withEquality<SharedSettings>(
    (left, right) =>
      left?.upNextRules === right?.upNextRules && left?.sidebarTabs === right?.sidebarTabs,
  ),
);
const NO_RULES = { rows: null, leaveOut: [] };
const NO_NAMES: ReadonlyMap<string, string> = new Map();

const snapshotAtom = Atom.make((get): UpNextSnapshot | null => {
  if (!get(upNextEnabledAtom)) return null;
  const shells = get(listShellsAtom);
  const route = get(activeNavigationRouteAtom).threadRef;
  const routeKey = route === null ? null : scopedThreadKey(route);
  const live = route === null ? null : get(liveRequestsAtom(routeKey));
  const context = get(threadRuleContextAtom);
  const shared = get(sharedSettingsAtom);
  const shown = get(sidebarTabsAtom);
  // A rule can name a tab while the phone shows none.
  const tabs = shown?.compiled ?? (shared === null ? null : compileSidebarTabs(shared.sidebarTabs));
  const openTab = shown === null ? null : get(openSidebarTabAtom);
  return buildUpNextSnapshot<never>({
    shells,
    listed: get(listedThreadsAtom),
    // A machine that connects at launch keeps its threads in place instead of moving them twice.
    isOnline: ({ environmentId }) => {
      const phase = get(shownConnectionPhaseAtom(environmentId));
      return phase === "connected" || phase === "connecting";
    },
    helpers: get(helpersAtom),
    drafts: get(draftKeysAtom),
    queued: appAtomRegistry.get(upNextAtom).queued,
    ignoresRead: get(ignoresReadAtom),
    pinnedFirst: get(pinnedFirstAtom),
    rules: shared?.upNextRules ?? NO_RULES,
    context,
    tabs: shown === null ? "all" : get(tabsModeAtom),
    tabNames: shown?.names ?? NO_NAMES,
    tabIdOf: (thread) => (tabs === null ? "" : resolveSidebarThreadTabId(thread, tabs, context)),
    inOpenTab: (thread) =>
      shown === null ||
      openTab === null ||
      openTabShowsThread(openTab, thread, { compiled: shown.compiled, context }),
    route,
    routeKey,
    openKey: route === null ? null : scopedThreadKey(resolveListedAncestorThreadRef(route, shells)),
    fromList: false,
    live,
    // A side chat that a link opened can stay out of the list of threads. Once its chat is there,
    // nothing else is to come, so the button does not wait for the machine.
    phase:
      route === null || live !== null
        ? null
        : (get(shownConnectionPhaseAtom(route.environmentId)) ?? null),
    machines: [],
    projects: [],
    navigate: ({ environmentId, threadId }: ScopedThreadRef) =>
      openAppLink({ kind: "thread", environmentId, threadId }),
  });
}).pipe(Atom.withLabel("nitro:fork:up-next-snapshot"));

const machineMapState = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "nitro:fork:machine-map-state",
  tag: WS_METHODS.machineMapSubscribe,
  idleTtlMs: 0,
});

const connectedMachinesAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].filter(
    (environmentId) => get(shownConnectionPhaseAtom(environmentId)) === "connected",
  ),
).pipe(
  Atom.withEquality<ReadonlyArray<EnvironmentId>>((left, right) => left.join() === right.join()),
);

/** The shared client settings of the first machine on kitshn, or null without one. */
const sharedClientSettings = createFirstJoinedMachine({
  connectedAtom: connectedMachinesAtom,
  answerAtom: (environmentId: EnvironmentId) =>
    Atom.map(
      machineMapState({ environmentId, input: {} }),
      (result): MachineAnswer<SettingValues> => {
        const state = Option.getOrNull(AsyncResult.value(result));
        if (state === null) return AsyncResult.isFailure(result) ? "notJoined" : null;
        return state.joined ? { joined: state.settings.client } : "notJoined";
      },
    ),
});

/** A change on this phone stays until the shared value of that setting changes again (MM-416). */
function applySharedSettings(client: SettingValues | null): void {
  if (client === null) return;
  const before = readPreferences().upNextAppliedSharedSettings;
  const plan = sharedSettingsToApply(sharedUpNextSettings(client), before);
  if (stableStringify(plan.applied) === stableStringify(before)) return;
  void savePreferences({
    ...sharedUpNextSettings(plan.changed),
    upNextAppliedSharedSettings: plan.applied,
  });
}

function publish(snapshot: UpNextSnapshot | null): void {
  if (snapshot !== null) upNext.publishUpNext(snapshot);
  else if (appAtomRegistry.get(upNextAtom).snapshot !== null)
    appAtomRegistry.set(upNextAtom, EMPTY_UP_NEXT);
}

/** Before the first render, so that the list never shows in another order first. */
export function installUpNext(): void {
  installSidebarTabs();
  appAtomRegistry.subscribe(snapshotAtom, publish, { immediate: true });
  // One more stream, which can wait until the first rows show.
  void whenLaunchSettled().then(() => {
    appAtomRegistry.subscribe(sharedClientSettings.valueAtom, applySharedSettings, {
      immediate: true,
    });
    // A machine can join kitshn while it stays connected.
    onAppStateChange((state) => {
      if (state === "active") sharedClientSettings.askAgain(appAtomRegistry);
    });
  });
}
