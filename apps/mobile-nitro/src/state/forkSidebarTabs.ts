/**
 * Fork: the sidebar tabs of the desktop above the Chats list. They are the server setting
 * `sidebarTabs` of the first machine in the list of the phone that has `mobileSidebarTabs` on.
 * kitshn gives every machine the same tabs. While no machine has the setting on, nothing is worked out.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { notSharedText } from "@t3tools/client-runtime/fork/saveForAll";
import { createSidebarTabEditCommand } from "@t3tools/client-runtime/fork/sidebarTabCommand";
import {
  existingOpenTab,
  followOpenThread,
  type OpenSidebarTab,
  pickSidebarTab,
} from "@t3tools/client-runtime/fork/sidebarTabView";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  sidebarDefaultTabName,
  sidebarTabThreadKey,
} from "@t3tools/client-runtime/state/sidebarTabs";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTabEdit } from "@t3tools/contracts/forkSidebarTabEdit";
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { applySidebarTabEdit } from "@t3tools/shared/sidebarTabEdits";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { activeNavigationRouteAtom } from "../navigation/rootNavigation.ts";
import { alert } from "../ui/uikit.ts";
import { environmentCatalog, environmentPresentations } from "./environments.ts";
import { listedThreadsAtom, listShellsAtom, threadRuleContextAtom } from "./forkListedThreads.ts";
import { preferencesAtom, savePreferences } from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { shownConnectionPhaseAtom } from "./threads.ts";

interface TabsSource {
  readonly environmentId: EnvironmentId;
  readonly saved: SidebarTabs;
}

const sourceAtom = Atom.make((get): TabsSource | null => {
  let offline: TabsSource | null = null;
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (settings?.mobileSidebarTabs !== true) continue;
    const phase = get(shownConnectionPhaseAtom(environmentId));
    const source = { environmentId, saved: settings.sidebarTabs };
    // A machine that connects at launch keeps its tabs in place instead of swapping them twice.
    if (phase === "connected" || phase === "connecting") return source;
    offline ??= source;
  }
  return offline;
}).pipe(Atom.withEquality<TabsSource | null>((left, right) => Equal.equals(left, right)));

/** The edits that the tabs on screen already have and the settings of their machine do not. */
interface Shown {
  readonly environmentId: EnvironmentId;
  /** What the machine had. Any other value from it ends this, whoever made it. */
  readonly over: SidebarTabs;
  readonly edits: ReadonlyArray<SidebarTabEdit>;
}
const shownEditsAtom = Atom.make<Shown | null>(null).pipe(Atom.keepAlive);

/** The tabs and the machine that keeps them, or null while the phone shows none. */
export const sidebarTabsAtom = Atom.make((get) => {
  const source = get(sourceAtom);
  if (source === null) return null;
  const { environmentId, saved } = source;
  const shown = get(shownEditsAtom);
  const settings =
    shown?.environmentId === environmentId && Equal.equals(shown.over, saved)
      ? shown.edits.reduce((tabs, edit) => applySidebarTabEdit(tabs, edit) ?? tabs, saved)
      : saved;
  return {
    environmentId,
    settings,
    compiled: compileSidebarTabs(settings),
    names: new Map([
      [DEFAULT_SIDEBAR_TAB_ID, sidebarDefaultTabName(settings)],
      ...settings.tabs.map(({ id, name }) => [id, name] as const),
    ]),
  };
}).pipe(Atom.withLabel("nitro:fork:sidebar-tabs"));

const editCommand = createSidebarTabEditCommand(connectionAtomRuntime);

const BLOCKS = {
  offline: msg("The machine that keeps the tabs is not connected."),
  denied: msg("This phone may not change the settings of this machine."),
  outdated: msg("The machine that keeps the tabs needs a newer T3 Code."),
} as const;

/**
 * Why the tabs of a machine cannot change now, or null. It asks for the real connection: right
 * after a return to the app, the screen still shows the one from before.
 */
export const sidebarTabsBlockAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): (typeof BLOCKS)[keyof typeof BLOCKS] | null => {
    if (get(environmentPresentations.connectionPhaseAtom(environmentId)) !== "connected")
      return BLOCKS.offline;
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.sidebarTabEdits !== true) return BLOCKS.outdated;
    return get(editCommand.permissionAtom(environmentId)) ? null : BLOCKS.denied;
  }),
);

/** Ends the view of an edit whose answer came, when the machine sends no new value. */
const SHOWN_FOR_MS = 3_000;

function showEdit(environmentId: EnvironmentId, edit: SidebarTabEdit): () => void {
  const over = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.sidebarTabs;
  if (over === undefined) return () => {};
  appAtomRegistry.update(shownEditsAtom, (shown) =>
    shown?.environmentId === environmentId && Equal.equals(shown.over, over)
      ? { ...shown, edits: [...shown.edits, edit] }
      : { environmentId, over, edits: [edit] },
  );
  return () =>
    appAtomRegistry.update(
      shownEditsAtom,
      (shown) => shown && { ...shown, edits: shown.edits.filter((entry) => entry !== edit) },
    );
}

/**
 * Sends one change to the machine whose tabs were on screen, and to no other. That machine applies
 * it to the tabs that it has then. False when it did not leave.
 */
export function editSidebarTabs(environmentId: EnvironmentId, edit: SidebarTabEdit): boolean {
  const title = m(msg("Tabs not saved"));
  const block = appAtomRegistry.get(sidebarTabsBlockAtom(environmentId));
  if (block !== null) {
    alert(title, m(block));
    return false;
  }
  const hide = showEdit(environmentId, edit);
  const target = { environmentId, input: edit };
  void runAtomCommand(appAtomRegistry, editCommand, target, { reportFailure: false }).then(
    (result) => {
      if (result._tag === "Success") {
        const { outcome, shared } = result.value;
        if (outcome === "gone") {
          hide();
          alert(title, m(msg("This tab no longer exists. Another device may have deleted it.")));
          return;
        }
        setTimeout(hide, SHOWN_FOR_MS);
        if (shared === "failed") {
          const notice = notSharedText("sidebarTabs", m);
          alert(notice.title, notice.description);
        }
        return;
      }
      hide();
      if (isAtomCommandInterrupted(result)) return;
      if (isAtomCommandOutcomeUnknown(result)) {
        alert(
          m(msg("No answer from the server")),
          m(msg("Your last changes may not be saved. Check them here.")),
        );
        return;
      }
      const error = squashAtomCommandFailure(result);
      alert(
        title,
        error instanceof Error ? error.message : m(msg("Try reconnecting and saving again.")),
      );
    },
  );
  return true;
}

/** Null until something opens a tab. The saved one counts until then. */
const chosenTabAtom = Atom.make<OpenSidebarTab | null>(null).pipe(Atom.keepAlive);
const savedTabIdAtom = Atom.map(preferencesAtom, ({ sidebarTabId }) => sidebarTabId);

/** The first tab, once another device deleted the open one. */
export const openSidebarTabAtom = Atom.make((get): OpenSidebarTab => {
  const state = get(chosenTabAtom) ?? { tabId: get(savedTabIdAtom), followed: null, held: null };
  const tabs = get(sidebarTabsAtom);
  return tabs === null ? state : existingOpenTab(state, tabs.compiled);
}).pipe(Atom.withLabel("nitro:fork:open-sidebar-tab"));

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
  setOpenTab(pickSidebarTab(appAtomRegistry.get(openSidebarTabAtom), tabId));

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
