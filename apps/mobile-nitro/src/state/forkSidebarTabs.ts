/**
 * Fork: the sidebar tabs of the desktop above the Chats list. They are the server setting
 * `sidebarTabs` of the first machine in the list of the phone that has `mobileSidebarTabs` on.
 * kitshn gives every machine the same tabs. While no machine has the setting on, nothing is worked out.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createSaveForAll, notSharedText } from "@t3tools/client-runtime/fork/saveForAll";
import {
  createEditQueue,
  type WaitingEdits,
  withWaitingEdits,
} from "@t3tools/client-runtime/fork/settingEditQueue";
import { createSharedSettingSave } from "@t3tools/client-runtime/fork/sharedSettingSave";
import {
  existingTabId,
  followOpenThread,
  type OpenSidebarTab,
} from "@t3tools/client-runtime/fork/sidebarTabView";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  compileSidebarTabs,
  createSidebarTab,
  DEFAULT_SIDEBAR_TAB_ID,
  pruneSidebarTabAssignments,
  sidebarDefaultTabName,
  sidebarTabThreadKey,
} from "@t3tools/client-runtime/state/sidebarTabs";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { activeNavigationRouteAtom } from "../navigation/rootNavigation.ts";
import { randomUUID } from "../platform/native.ts";
import { alert } from "../ui/uikit.ts";
import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { listedThreadsAtom, listShellsAtom, threadRuleContextAtom } from "./forkListedThreads.ts";
import { preferencesAtom, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
} from "./server.ts";
import { shownConnectionPhaseAtom } from "./threads.ts";

interface TabsSource {
  readonly environmentId: EnvironmentId;
  readonly saved: SidebarTabs;
  readonly isConnected: boolean;
}

const sourceAtom = Atom.make((get): TabsSource | null => {
  let offline: TabsSource | null = null;
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (settings?.mobileSidebarTabs !== true) continue;
    const phase = get(shownConnectionPhaseAtom(environmentId));
    const source = {
      environmentId,
      saved: settings.sidebarTabs,
      isConnected: phase === "connected",
    };
    // A machine that connects at launch keeps its tabs in place instead of swapping them twice.
    if (phase === "connected" || phase === "connecting") return source;
    offline ??= source;
  }
  return offline;
}).pipe(Atom.withEquality<TabsSource | null>((left, right) => Equal.equals(left, right)));

type Waiting = Readonly<Record<EnvironmentId, WaitingEdits<SidebarTabs>>>;
const waitingEditsAtom = Atom.make<Waiting>({}).pipe(Atom.keepAlive);

/** The tabs with the edits that still wait for the server, or null while the phone shows none. */
export const sidebarTabsAtom = Atom.make((get) => {
  const source = get(sourceAtom);
  if (source === null) return null;
  const settings = withWaitingEdits(source.saved, get(waitingEditsAtom)[source.environmentId]);
  return {
    settings,
    compiled: compileSidebarTabs(settings),
    names: new Map([
      [DEFAULT_SIDEBAR_TAB_ID, sidebarDefaultTabName(settings)],
      ...settings.tabs.map(({ id, name }) => [id, name] as const),
    ]),
  };
}).pipe(Atom.withLabel("nitro:fork:sidebar-tabs"));

/** Whether this phone may change the tabs now. */
export const canEditSidebarTabsAtom = Atom.make((get) => {
  const source = get(sourceAtom);
  return (
    source?.isConnected === true &&
    sessionHasScope(
      get(environmentSession.sessionStateAtom(source.environmentId)),
      AuthSettingsWriteScope,
    )
  );
});

const UNKNOWN_MACHINE_MAP = Atom.make(AsyncResult.initial<never>());
/** Asks the machine of the tabs only, so it opens no stream to learn which ones are on kitshn. */
const forAll = createSaveForAll({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  presentationsAtom: environmentPresentations.presentationsAtom,
  machineMapState: () => UNKNOWN_MACHINE_MAP,
  updateSettings: serverEnvironment.updateSettings,
  canWrite: (environmentId) => readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  later: (share) => share(),
  show: (key, isShared) => {
    if (isShared) return;
    const { title, description } = notSharedText(key, m);
    alert(title, description);
  },
});

const save = createSharedSettingSave({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  updateSettings: (request, options) =>
    forAll.saveSettings(forAll.publisherOf([request.environmentId]), request, options),
  showFailure: (_, error) =>
    error === null
      ? alert(
          m(msg("No answer from the server")),
          m(msg("Your last changes may not be saved. Check them here.")),
        )
      : alert(
          m(msg("Tabs not saved")),
          error instanceof Error ? error.message : m(msg("Try reconnecting and saving again.")),
        ),
});

const queues = new Map<EnvironmentId, ReturnType<typeof createEditQueue<SidebarTabs>>>();

function queueOf(environmentId: EnvironmentId) {
  const known = queues.get(environmentId);
  if (known !== undefined) return known;
  const settings = serverEnvironment.settingsValueAtom(environmentId);
  const queue = createEditQueue<SidebarTabs>({
    read: () => appAtomRegistry.get(settings)?.sidebarTabs ?? null,
    save: (value) => save(environmentId, "sidebarTabs", value),
    publish: (waiting) =>
      appAtomRegistry.update(waitingEditsAtom, (all) => ({ ...all, [environmentId]: waiting })),
  });
  appAtomRegistry.subscribe(settings, queue.follow);
  queues.set(environmentId, queue);
  return queue;
}

/** Changes the tabs. `change` must be pure: it runs again on the newest value. */
export function editSidebarTabs(change: (current: SidebarTabs) => SidebarTabs): boolean {
  const source = appAtomRegistry.get(sourceAtom);
  if (source === null || !appAtomRegistry.get(canEditSidebarTabsAtom)) {
    alert(
      m(msg("Tabs not saved")),
      source?.isConnected === true
        ? m(msg("This phone may not change the settings of this machine."))
        : m(msg("The machine that keeps the tabs is not connected.")),
    );
    return false;
  }
  queueOf(source.environmentId).edit((current) => pruneSidebarTabAssignments(change(current)));
  return true;
}

/** Makes a tab, with a change of its own such as its name, and opens it. */
export function addSidebarTab(change: (settings: SidebarTabs, id: string) => SidebarTabs): void {
  const id = randomUUID();
  if (editSidebarTabs((current) => change(createSidebarTab(current, id), id))) selectSidebarTab(id);
}

/** Null until something opens a tab. The saved one counts until then. */
const chosenTabAtom = Atom.make<OpenSidebarTab | null>(null).pipe(Atom.keepAlive);
const savedTabIdAtom = Atom.map(preferencesAtom, ({ sidebarTabId }) => sidebarTabId);

export const openSidebarTabAtom = Atom.make(
  (get): OpenSidebarTab =>
    get(chosenTabAtom) ?? { tabId: get(savedTabIdAtom), followed: null, held: null },
).pipe(Atom.withLabel("nitro:fork:open-sidebar-tab"));

/** The preferences have many readers, so a tap does not wait for them. */
const STORE_DELAY_MS = 1_000;
let storeTimer: ReturnType<typeof setTimeout> | undefined;

function setOpenTab(next: OpenSidebarTab): void {
  const { tabId } = appAtomRegistry.get(openSidebarTabAtom);
  appAtomRegistry.set(chosenTabAtom, next);
  if (next.tabId === tabId) return;
  clearTimeout(storeTimer);
  storeTimer = setTimeout(() => void savePreferences({ sidebarTabId: next.tabId }), STORE_DELAY_MS);
}

export const selectSidebarTab = (tabId: string) =>
  setOpenTab({ ...appAtomRegistry.get(openSidebarTabAtom), tabId });

/** The open tab, or the first one when another device deleted it. */
export const openSidebarTabIdAtom = Atom.make((get) => {
  const tabs = get(sidebarTabsAtom);
  return tabs === null ? null : existingTabId(get(openSidebarTabAtom).tabId, tabs.compiled);
});

const openThreadAtom = Atom.make((get) => {
  const tabs = get(sidebarTabsAtom);
  if (tabs === null) return null;
  const route = get(activeNavigationRouteAtom).threadRef;
  const threadKey =
    route === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(route, get(listShellsAtom)));
  const thread =
    threadKey === null
      ? null
      : (get(listedThreadsAtom).find((entry) => sidebarTabThreadKey(entry) === threadKey) ?? null);
  const { settings, compiled } = tabs;
  return { settings, compiled, threadKey, thread, context: get(threadRuleContextAtom) };
});

export function installSidebarTabs(): void {
  appAtomRegistry.subscribe(
    openThreadAtom,
    (now) => {
      if (now === null) return;
      const state = appAtomRegistry.get(openSidebarTabAtom);
      const next = followOpenThread(state, now);
      if (next !== state) setOpenTab(next);
    },
    { immediate: true },
  );
}
