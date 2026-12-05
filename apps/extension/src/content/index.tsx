import "../ui/initI18n";
import type { BrowserExtensionThreadCard, BrowserExtensionWatchRequest } from "@t3tools/contracts";
import { RefreshCwIcon, SettingsIcon, ZapIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  canWatchForEnvironment,
  endpointUrlForEnvironment,
  type ExtensionPublicState,
  type ExtensionPushMessage,
  type ExtensionRequest,
  type MatchBatchResponse,
  type MatchPageResponse,
  type RecentThreadsResponse,
} from "../shared/messages";
import {
  collectGitHubContextualActions,
  collectGitHubListItems,
  findGitHubPanelMountTarget,
  isGitHubUrl,
  parseGitHubPageFromUrl,
} from "../sites/github";
import {
  collectJiraContextualActions,
  collectJiraListItems,
  findJiraPanelMountTarget,
  isJiraUrl,
  parseJiraPageFromUrl,
} from "../sites/jira";
import type { ContextualAskAction, ListSurfaceItem, PageDetailContext } from "../sites/types";
import { AskT3Menu } from "../ui/AskT3Menu";
import { ExtensionThreadCard } from "../ui/ExtensionThreadCard";
import { ThemeSurface } from "../ui/ShadowThemeHost";
import { StatusBadge } from "../ui/StatusBadge";
import extensionCssText from "../ui/styles.css?inline";

const PANEL_HOST_ATTR = "data-t3-ext-panel";
const BADGE_HOST_ATTR = "data-t3-ext-badge";
const ACTION_HOST_ATTR = "data-t3-ext-action";

interface MountedShadow {
  readonly host: HTMLElement;
  readonly root: Root;
}

const mountedPanels = new Map<string, MountedShadow>();
const mountedBadges = new Map<string, MountedShadow>();
const mountedActions = new Map<string, MountedShadow>();

let currentState: ExtensionPublicState | null = null;
let currentPage: PageDetailContext | null = null;
let currentPageThreads: ReadonlyArray<BrowserExtensionThreadCard> = [];
let lastUrl = "";
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let pendingHiddenRefresh = false;

function sendBg<T>(message: ExtensionRequest): Promise<T> {
  return chrome.runtime.sendMessage<T>(message);
}

function openExtensionUrl(url: string): void {
  if (url.startsWith("t3code://") || url.startsWith("t3-thread://")) {
    const link = document.createElement("a");
    link.href = url;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  void sendBg({ type: "openUrl", url });
}

async function searchRecentThreads(
  query: string,
): Promise<ReadonlyArray<BrowserExtensionThreadCard>> {
  const response = await sendBg<RecentThreadsResponse | { readonly ok: false }>({
    type: "recentThreads",
    search: query,
    includeArchived: currentState?.settings.includeArchived ?? false,
    includeSubagents: currentState?.settings.includeSubagents ?? false,
    limit: 25,
  });
  return response && response.ok ? response.threads : [];
}

async function handleToggleWatch(
  environmentId: string,
  watch: BrowserExtensionWatchRequest,
): Promise<void> {
  const response = await sendBg<
    { readonly ok: true } | { readonly ok: false; readonly error?: string }
  >({ type: "toggleWatch", environmentId, watch });
  if (!response || !response.ok) {
    throw new Error(response?.error ?? "Failed to update watch status.");
  }
  await refreshCurrentPage();
}

let extensionStyleSheet: CSSStyleSheet | null = null;

// One parsed sheet shared by every panel, badge and action mount on the page.
function sharedStyleSheet(): CSSStyleSheet {
  if (!extensionStyleSheet) {
    extensionStyleSheet = new CSSStyleSheet();
    extensionStyleSheet.replaceSync(extensionCssText);
  }
  return extensionStyleSheet;
}

function createShadowMount(
  hostTag: "div" | "span",
  attrName: string,
  attrValue: string,
): MountedShadow {
  const host = document.createElement(hostTag);
  host.setAttribute("data-t3-ext-root", "1");
  host.setAttribute(attrName, attrValue);
  if (hostTag === "span") {
    host.style.display = "inline-flex";
    host.style.verticalAlign = "middle";
    host.style.marginLeft = "6px";
  } else {
    host.style.display = "block";
    host.style.marginBottom = "12px";
  }
  // Closed shadow root keeps rendered thread metadata inaccessible to host page scripts.
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.adoptedStyleSheets = [sharedStyleSheet()];
  const container = document.createElement("div");
  shadow.appendChild(container);
  const root = createRoot(container);
  return { host, root };
}

function unmountMap(map: Map<string, MountedShadow>): void {
  for (const entry of map.values()) {
    entry.root.unmount();
    entry.host.remove();
  }
  map.clear();
}

function RelatedThreadsPanel({
  page,
  threads,
  state,
  onRefresh,
}: {
  readonly page: PageDetailContext;
  readonly threads: ReadonlyArray<BrowserExtensionThreadCard>;
  readonly state: ExtensionPublicState;
  readonly onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const visibleThreads = showAll ? threads : threads.slice(0, state.settings.maxCardsPerPage);
  const hiddenCount = Math.max(0, threads.length - visibleThreads.length);

  const triggerRefresh = async () => {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  };

  return (
    <ThemeSurface appearance={state.appearance}>
      <div className="rounded-lg border border-sidebar-border bg-sidebar p-2.5 text-sidebar-foreground shadow-xs">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <ZapIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-xs font-semibold text-sidebar-foreground">T3 Code</span>
            {threads.length > 0 ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {threads.length}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {state.configured ? (
              <AskT3Menu
                compact
                templateKind={page.templateKind}
                templates={state.settings.templates}
                context={page.templateContext}
                relatedThreads={threads}
                openTarget={state.settings.openTarget}
                endpointUrl={state.primaryEndpointUrl}
                resolveEndpointUrl={(envId) => endpointUrlForEnvironment(state, envId)}
                newThreadRepo={page.newThreadRepo}
                newThreadPr={page.newThreadPr}
                onSearchRecent={searchRecentThreads}
                onOpenUrl={openExtensionUrl}
              />
            ) : null}
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void triggerRefresh()}
              aria-label="Refresh T3 threads"
              className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RefreshCwIcon aria-hidden className={`size-3 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => void sendBg({ type: "openOptions" })}
              aria-label="Open T3 extension settings"
              className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <SettingsIcon aria-hidden className="size-3" />
            </button>
          </div>
        </div>

        {!state.configured ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card px-2.5 py-2 text-xs text-muted-foreground">
            <span>Connect a T3 Code server to see linked threads.</span>
            <button
              type="button"
              onClick={() => void sendBg({ type: "openOptions" })}
              className="shrink-0 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground"
            >
              Connect
            </button>
          </div>
        ) : threads.length === 0 ? (
          <p className="px-1 py-1 text-xs text-muted-foreground">
            No related threads for {page.heading}.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {visibleThreads.map((card, index) => (
                <ExtensionThreadCard
                  key={`${card.environmentId}:${card.id}`}
                  card={card}
                  appearance={state.appearance}
                  openTarget={state.settings.openTarget}
                  endpointUrl={endpointUrlForEnvironment(state, card.environmentId)}
                  canWatch={canWatchForEnvironment(state, card.environmentId)}
                  highlighted={
                    index === 0 &&
                    (card.matchReason === "pr-link" || card.matchReason === "issue-link")
                  }
                  onOpenUrl={openExtensionUrl}
                  onToggleWatch={handleToggleWatch}
                />
              ))}
            </ul>
            {hiddenCount > 0 ? (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="mt-0.5 w-full rounded-md border border-border/60 bg-card px-2 py-1 text-center text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Show {hiddenCount} more
              </button>
            ) : null}
          </div>
        )}
      </div>
    </ThemeSurface>
  );
}

function renderPanel(
  page: PageDetailContext,
  threads: ReadonlyArray<BrowserExtensionThreadCard>,
  state: ExtensionPublicState,
): void {
  const target =
    page.site === "github"
      ? findGitHubPanelMountTarget(document, page)
      : findJiraPanelMountTarget(document);
  if (!target) {
    unmountMap(mountedPanels);
    return;
  }

  let mount = mountedPanels.get(page.pageKey);
  if (!mount || !mount.host.isConnected) {
    unmountMap(mountedPanels);
    mount = createShadowMount("div", PANEL_HOST_ATTR, page.pageKey);
    if (target.position === "prepend") {
      target.container.prepend(mount.host);
    } else if (target.position === "before") {
      target.container.before(mount.host);
    } else {
      target.container.after(mount.host);
    }
    mountedPanels.set(page.pageKey, mount);
  }

  mount.root.render(
    <RelatedThreadsPanel
      page={page}
      threads={threads}
      state={state}
      onRefresh={refreshCurrentPage}
    />,
  );
}

function renderContextualActions(
  actions: ReadonlyArray<ContextualAskAction>,
  threads: ReadonlyArray<BrowserExtensionThreadCard>,
  state: ExtensionPublicState,
): void {
  if (!state.configured) {
    unmountMap(mountedActions);
    return;
  }
  const activeKeys = new Set(actions.map((action) => action.actionKey));
  for (const [key, mounted] of mountedActions) {
    if (!activeKeys.has(key) || !mounted.host.isConnected) {
      mounted.root.unmount();
      mounted.host.remove();
      mountedActions.delete(key);
    }
  }

  for (const action of actions) {
    let mount = mountedActions.get(action.actionKey);
    if (!mount || !mount.host.isConnected) {
      mount = createShadowMount("span", ACTION_HOST_ATTR, action.actionKey);
      action.mountTarget.appendChild(mount.host);
      mountedActions.set(action.actionKey, mount);
    }
    const element: ReactNode = (
      <ThemeSurface appearance={state.appearance}>
        <AskT3Menu
          compact
          label={action.label}
          templateKind={action.templateKind}
          templates={state.settings.templates}
          context={action.context}
          relatedThreads={threads}
          openTarget={state.settings.openTarget}
          endpointUrl={state.primaryEndpointUrl}
          resolveEndpointUrl={(envId) => endpointUrlForEnvironment(state, envId)}
          newThreadRepo={action.newThreadRepo}
          newThreadPr={action.newThreadPr}
          onSearchRecent={searchRecentThreads}
          onOpenUrl={openExtensionUrl}
        />
      </ThemeSurface>
    );
    mount.root.render(element);
  }
}

async function refreshListBadges(
  items: ReadonlyArray<ListSurfaceItem>,
  state: ExtensionPublicState,
): Promise<void> {
  if (!state.configured || !state.settings.showListBadges || items.length === 0) {
    unmountMap(mountedBadges);
    return;
  }

  const batchItems = items.slice(0, 150).map((item) => ({
    itemKey: item.itemKey,
    query: item.query,
  }));
  const response = await sendBg<MatchBatchResponse | { readonly ok: false }>({
    type: "matchBatch",
    items: batchItems,
    includeArchived: state.settings.includeArchived,
    includeSubagents: state.settings.includeSubagents,
    limitPerItem: 6,
  });
  if (!response || !response.ok) return;

  currentState = response.state;
  const activeKeys = new Set<string>();

  for (const item of items) {
    const matched = response.matches[item.itemKey];
    if (!matched || matched.length === 0) continue;
    activeKeys.add(item.itemKey);

    let mount = mountedBadges.get(item.itemKey);
    if (!mount || !mount.host.isConnected) {
      mount = createShadowMount("span", BADGE_HOST_ATTR, item.itemKey);
      item.anchor.after(mount.host);
      mountedBadges.set(item.itemKey, mount);
    }

    mount.root.render(
      <ThemeSurface appearance={response.state.appearance}>
        <StatusBadge
          threads={matched}
          appearance={response.state.appearance}
          openTarget={response.state.settings.openTarget}
          resolveEndpointUrl={(envId) => endpointUrlForEnvironment(response.state, envId)}
          canWatchForEnvironment={(envId) => canWatchForEnvironment(response.state, envId)}
          onOpenUrl={openExtensionUrl}
          onToggleWatch={handleToggleWatch}
        />
      </ThemeSurface>,
    );
  }

  for (const [key, mounted] of mountedBadges) {
    if (!activeKeys.has(key) || !mounted.host.isConnected) {
      mounted.root.unmount();
      mounted.host.remove();
      mountedBadges.delete(key);
    }
  }
}

function detectPageContext(url: URL, state: ExtensionPublicState): PageDetailContext | null {
  if (state.settings.enabledSites.github && isGitHubUrl(url)) {
    return parseGitHubPageFromUrl(url, document);
  }
  if (
    state.settings.enabledSites.jira &&
    isJiraUrl(url, state.settings.enabledSites.customJiraHosts)
  ) {
    return parseJiraPageFromUrl(url, state.settings.enabledSites.customJiraHosts, document);
  }
  return null;
}

async function refreshCurrentPage(): Promise<void> {
  const stateResp = await sendBg<
    { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
  >({
    type: "getState",
  });
  if (!stateResp || !stateResp.ok) return;
  const state = stateResp.data;
  currentState = state;

  const url = new URL(window.location.href);
  const githubEnabled = state.settings.enabledSites.github && isGitHubUrl(url);
  const jiraEnabled =
    state.settings.enabledSites.jira && isJiraUrl(url, state.settings.enabledSites.customJiraHosts);

  if (!githubEnabled && !jiraEnabled) {
    unmountMap(mountedPanels);
    unmountMap(mountedBadges);
    unmountMap(mountedActions);
    return;
  }

  const page = detectPageContext(url, state);
  currentPage = page;

  if (page && page.query.kind !== "github-repo") {
    let threads: ReadonlyArray<BrowserExtensionThreadCard> = [];
    let latestState = state;
    if (state.configured) {
      const matchResp = await sendBg<MatchPageResponse | { readonly ok: false }>({
        type: "matchPage",
        query: page.query,
        includeArchived: state.settings.includeArchived,
        includeSubagents: state.settings.includeSubagents,
        limit: Math.max(state.settings.maxCardsPerPage * 2, 20),
      });
      if (matchResp && matchResp.ok) {
        threads = matchResp.threads;
        latestState = matchResp.state;
        currentState = latestState;
      }
    }
    currentPageThreads = threads;
    renderPanel(page, threads, latestState);

    const actions =
      page.site === "github"
        ? collectGitHubContextualActions(document, page)
        : collectJiraContextualActions(document, page);
    renderContextualActions(actions, threads, latestState);
  } else {
    currentPageThreads = [];
    unmountMap(mountedPanels);
    unmountMap(mountedActions);
  }

  const listItems = githubEnabled
    ? collectGitHubListItems(document)
    : jiraEnabled
      ? collectJiraListItems(document, url)
      : [];
  await refreshListBadges(listItems, currentState ?? state);
}

function scheduleRefresh(delayMs = 250): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshCurrentPage();
  }, delayMs);
}

// Listen for live push updates from the background service worker (SSE stream).
chrome.runtime.onMessage.addListener((raw) => {
  if (!raw || typeof raw !== "object" || !("type" in raw)) return;
  const msg = raw as ExtensionPushMessage;
  if (document.visibilityState !== "visible") {
    if (msg.type === "stateUpdated") {
      currentState = msg.state;
    }
    pendingHiddenRefresh = true;
    return;
  }
  if (msg.type === "stateUpdated") {
    currentState = msg.state;
    if (currentPage && currentPage.query.kind !== "github-repo") {
      renderPanel(currentPage, currentPageThreads, msg.state);
    }
    scheduleRefresh(150);
  } else if (msg.type === "threadsChanged") {
    scheduleRefresh(150);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && pendingHiddenRefresh) {
    pendingHiddenRefresh = false;
    scheduleRefresh(100);
  }
});

// Handle SPA navigations on GitHub (Turbo) and Jira (History API + dynamic DOM).
const observer = new MutationObserver(() => {
  if (window.location.href !== lastUrl) {
    lastUrl = window.location.href;
    unmountMap(mountedPanels);
    unmountMap(mountedBadges);
    unmountMap(mountedActions);
    scheduleRefresh(300);
    return;
  }
  if (currentPage && mountedPanels.size > 0) {
    const existing = mountedPanels.get(currentPage.pageKey);
    if (existing && !existing.host.isConnected) {
      scheduleRefresh(200);
    }
  }
});

observer.observe(document.body, { childList: true, subtree: true });
document.addEventListener("turbo:load", () => scheduleRefresh(150));
window.addEventListener("popstate", () => scheduleRefresh(150));

lastUrl = window.location.href;
scheduleRefresh(100);
