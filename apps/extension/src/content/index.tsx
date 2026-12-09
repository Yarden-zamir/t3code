import "../ui/initI18n";
import type { BrowserExtensionThreadCard, BrowserExtensionWatchRequest } from "@t3tools/contracts";
import { PortalContainerContext } from "@t3web/components/ui/portal-container";
import { ChevronDownIcon, RefreshCwIcon, SettingsIcon, ZapIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import {
  canWatchForEnvironment,
  endpointUrlForEnvironment,
  type ExtensionPublicState,
  type ExtensionPushMessage,
  type ExtensionRequest,
  type MatchBatchResponse,
  type MatchPageResponse,
  listCacheKey,
  matchCacheKey,
  type RecentThreadsResponse,
} from "../shared/messages";
import { summarizeListBadge } from "../shared/status";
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
import { Hint } from "../ui/Hint";
import { ThemeSurface } from "../ui/ShadowThemeHost";
import { StatusBadge } from "../ui/StatusBadge";
import extensionCssText from "../ui/styles.css?inline";

type Cards = ReadonlyArray<BrowserExtensionThreadCard>;

const PANEL_HOST_ATTR = "data-t3-ext-panel";
const BADGE_HOST_ATTR = "data-t3-ext-badge";
const ACTION_HOST_ATTR = "data-t3-ext-action";
const COLLAPSED_STORAGE_KEY = "t3ExtensionPanelCollapsedV1";
const MAX_BADGE_ITEMS = 150;

interface MountedShadow {
  readonly host: HTMLElement;
  readonly root: Root;
}

const mountedPanels = new Map<string, MountedShadow>();
const mountedBadges = new Map<string, MountedShadow>();
const mountedActions = new Map<string, MountedShadow>();

// Last known results for this tab, so re-renders and SPA navigations never wait on the network.
// Panels and list badges ask with different limits, so they keep separate entries.
const pageMatches = new Map<string, Cards>();
const badgeMatches = new Map<string, Cards>();
const badgeKeysInFlight = new Set<string>();

let currentState: ExtensionPublicState | null = null;
let currentPage: PageDetailContext | null = null;
let collapsedBySite: Readonly<Record<string, boolean>> = {};
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let syncFrame: number | null = null;
let missingBadgeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingHiddenRefresh = false;
let lastUrl = window.location.href;

function sendBg<T>(message: ExtensionRequest): Promise<T> {
  return chrome.runtime.sendMessage<T>(message);
}

function cacheKeyFor(query: PageDetailContext["query"], state: ExtensionPublicState): string {
  return matchCacheKey(query, state.settings.includeArchived, state.settings.includeSubagents);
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

async function searchRecentThreads(query: string): Promise<Cards> {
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

// One parsed sheet shared by every panel, badge, action and popup on the page.
function sharedStyleSheet(): CSSStyleSheet {
  if (!extensionStyleSheet) {
    extensionStyleSheet = new CSSStyleSheet();
    extensionStyleSheet.replaceSync(extensionCssText);
  }
  return extensionStyleSheet;
}

const KEY_EVENTS = ["keydown", "keyup", "keypress"] as const;
const POINTER_EVENTS = [
  "click",
  "dblclick",
  "mousedown",
  "mouseup",
  "pointerdown",
  "pointerup",
  "contextmenu",
  "dragstart",
] as const;

// Keys typed in our UI must not trigger the site's shortcuts, and clicks must not open or drag
// the site's card underneath. Escape still bubbles so popups can close on it.
function isolateHostEvents(host: HTMLElement): void {
  for (const type of KEY_EVENTS) {
    host.addEventListener(type, (event) => {
      if ((event as KeyboardEvent).key !== "Escape") event.stopPropagation();
    });
  }
  for (const type of POINTER_EVENTS) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }
}

// Open shadow roots: Base UI decides "inside or outside" a popup from event.composedPath(),
// which a closed root hides from document listeners.
function attachStyledShadow(host: HTMLElement): HTMLDivElement {
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sharedStyleSheet()];
  const container = document.createElement("div");
  shadow.appendChild(container);
  return container;
}

let overlayPortal: HTMLElement | null = null;
let overlayRoot: Root | null = null;

// One layer above the page that hosts every popup and tooltip, so site overflow never clips them.
function renderOverlay(state: ExtensionPublicState | null): void {
  if (!overlayRoot) {
    const host = document.createElement("div");
    host.setAttribute("data-t3-ext-root", "1");
    host.setAttribute("data-t3-ext-overlay", "1");
    // Full-viewport so popups get room to lay out; clicks pass through except on popups.
    Object.assign(host.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483647",
    });
    isolateHostEvents(host);
    document.documentElement.appendChild(host);
    const container = attachStyledShadow(host);
    const passThrough = new CSSStyleSheet();
    passThrough.replaceSync("[data-t3-overlay-portal] * { pointer-events: auto; }");
    host.shadowRoot?.adoptedStyleSheets.push(passThrough);
    overlayRoot = createRoot(container);
  }
  const root = overlayRoot;
  flushSync(() =>
    root.render(
      <ThemeSurface appearance={state?.appearance ?? null}>
        <div
          data-t3-overlay-portal=""
          ref={(element) => {
            overlayPortal = element;
          }}
        />
      </ThemeSurface>,
    ),
  );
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
    // Room for tilted status stickers and their offset shadows inside tight list rows.
    host.style.padding = "3px 5px 5px 3px";
    host.style.marginLeft = "3px";
  } else {
    host.style.display = "block";
    host.style.marginBottom = "12px";
  }
  isolateHostEvents(host);
  const root = createRoot(attachStyledShadow(host));
  return { host, root };
}

const renderedInputs = new WeakMap<MountedShadow, ReadonlyArray<unknown>>();

/** Renders only when `inputs` changed since the last render of this mount. */
function renderInMount(
  mount: MountedShadow,
  state: ExtensionPublicState,
  inputs: ReadonlyArray<unknown>,
  node: () => ReactNode,
): void {
  const previous = renderedInputs.get(mount);
  const allInputs = [state, overlayPortal, ...inputs];
  if (previous?.length === allInputs.length && previous.every((v, i) => v === allInputs[i])) {
    return;
  }
  renderedInputs.set(mount, allInputs);
  mount.root.render(
    <PortalContainerContext value={overlayPortal ?? undefined}>
      <ThemeSurface appearance={state.appearance}>{node()}</ThemeSurface>
    </PortalContainerContext>,
  );
}

function unmountEntry(map: Map<string, MountedShadow>, key: string): void {
  const entry = map.get(key);
  if (!entry) return;
  entry.root.unmount();
  entry.host.remove();
  map.delete(key);
}

function unmountMap(map: Map<string, MountedShadow>): void {
  for (const key of map.keys()) unmountEntry(map, key);
}

function RelatedThreadsPanel({
  page,
  threads,
  loading,
  state,
  collapsed,
  onToggleCollapsed,
  onRefresh,
}: {
  readonly page: PageDetailContext;
  readonly threads: Cards;
  readonly loading: boolean;
  readonly state: ExtensionPublicState;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onRefresh: () => Promise<void>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const visibleThreads = showAll ? threads : threads.slice(0, state.settings.maxCardsPerPage);
  const hiddenCount = Math.max(0, threads.length - visibleThreads.length);
  const summary = summarizeListBadge(threads);

  const triggerRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="rounded-lg border border-sidebar-border bg-sidebar p-2.5 text-sidebar-foreground shadow-xs">
      <div className={`flex items-center justify-between gap-2 ${collapsed ? "" : "mb-2"}`}>
        <Hint label={collapsed ? "Show T3 threads for this page" : "Hide T3 threads for this page"}>
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
            className="flex min-w-0 items-center gap-1.5 rounded-md text-left"
          >
            <ChevronDownIcon
              aria-hidden
              className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${collapsed ? "-rotate-90" : ""}`}
            />
            <ZapIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-xs font-semibold text-sidebar-foreground">T3 Code</span>
            {threads.length > 0 ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {threads.length}
              </span>
            ) : null}
            {collapsed && summary ? (
              <span className="truncate text-[11px] text-muted-foreground">{summary.label}</span>
            ) : null}
          </button>
        </Hint>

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
          <Hint label="Check T3 Code again for threads related to this page">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void triggerRefresh()}
              aria-label="Refresh T3 threads"
              className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RefreshCwIcon aria-hidden className={`size-3 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </Hint>
          <Hint label="Extension settings: servers, sites, templates and what to show">
            <button
              type="button"
              onClick={() => void sendBg({ type: "openOptions" })}
              aria-label="Open T3 extension settings"
              className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <SettingsIcon aria-hidden className="size-3" />
            </button>
          </Hint>
        </div>
      </div>

      {collapsed ? null : !state.configured ? (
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
          {loading ? "Looking for related threads…" : `No related threads for ${page.heading}.`}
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
  );
}

function findPanelTarget(page: PageDetailContext) {
  return page.site === "github"
    ? findGitHubPanelMountTarget(document, page)
    : findJiraPanelMountTarget(document);
}

function placeHost(
  host: HTMLElement,
  target: { readonly container: HTMLElement; readonly position: "prepend" | "before" | "after" },
): void {
  if (target.position === "prepend") target.container.prepend(host);
  else if (target.position === "before") target.container.before(host);
  else target.container.after(host);
}

function renderPanel(page: PageDetailContext, state: ExtensionPublicState, loading: boolean): void {
  for (const key of mountedPanels.keys()) {
    if (key !== page.pageKey) unmountEntry(mountedPanels, key);
  }
  let mount = mountedPanels.get(page.pageKey);
  if (!mount || !mount.host.isConnected) {
    const target = findPanelTarget(page);
    if (!target) return;
    mount ??= createShadowMount("div", PANEL_HOST_ATTR, page.pageKey);
    placeHost(mount.host, target);
    mountedPanels.set(page.pageKey, mount);
  }

  const threads = pageMatches.get(cacheKeyFor(page.query, state)) ?? [];
  const collapsed = collapsedBySite[page.site] === true;
  const inputs = [
    page.pageKey,
    page.heading,
    page.templateContext.title,
    threads,
    loading,
    collapsed,
  ];
  renderInMount(mount, state, inputs, () => (
    <RelatedThreadsPanel
      page={page}
      threads={threads}
      loading={loading}
      state={state}
      collapsed={collapsed}
      onToggleCollapsed={() => {
        collapsedBySite = { ...collapsedBySite, [page.site]: !collapsed };
        void chrome.storage.local.set({ [COLLAPSED_STORAGE_KEY]: collapsedBySite });
        renderPanel(page, state, loading);
      }}
      onRefresh={refreshCurrentPage}
    />
  ));
}

function renderContextualActions(
  actions: ReadonlyArray<ContextualAskAction>,
  threads: Cards,
  state: ExtensionPublicState,
): void {
  if (!state.configured) {
    unmountMap(mountedActions);
    return;
  }
  const activeKeys = new Set(actions.map((action) => action.actionKey));
  for (const key of mountedActions.keys()) {
    if (!activeKeys.has(key)) unmountEntry(mountedActions, key);
  }

  for (const action of actions) {
    let mount = mountedActions.get(action.actionKey);
    if (!mount) {
      mount = createShadowMount("span", ACTION_HOST_ATTR, action.actionKey);
      mountedActions.set(action.actionKey, mount);
    }
    // Move the existing button back after a site re-render instead of rebuilding it.
    if (mount.host.parentElement !== action.mountTarget) action.mountTarget.appendChild(mount.host);
    renderInMount(mount, state, [threads, action.label, action.context.url], () => (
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
    ));
  }
}

function collectListItems(url: URL, state: ExtensionPublicState): ReadonlyArray<ListSurfaceItem> {
  if (!state.configured || !state.settings.showListBadges) return [];
  if (state.settings.enabledSites.github && isGitHubUrl(url)) {
    return collectGitHubListItems(document).slice(0, MAX_BADGE_ITEMS);
  }
  if (
    state.settings.enabledSites.jira &&
    isJiraUrl(url, state.settings.enabledSites.customJiraHosts)
  ) {
    return collectJiraListItems(document, url).slice(0, MAX_BADGE_ITEMS);
  }
  return [];
}

/** Renders badges from known results only; returns the items that still need a lookup. */
function renderBadges(
  items: ReadonlyArray<ListSurfaceItem>,
  state: ExtensionPublicState,
): ReadonlyArray<ListSurfaceItem> {
  const missing: ListSurfaceItem[] = [];
  const activeKeys = new Set<string>();

  for (const item of items) {
    const matched = badgeMatches.get(cacheKeyFor(item.query, state));
    if (matched === undefined) {
      missing.push(item);
      // Keep a badge already on screen while its result is looked up.
      const kept = mountedBadges.get(item.itemKey);
      if (kept) {
        activeKeys.add(item.itemKey);
        if (kept.host.previousElementSibling !== item.anchor) item.anchor.after(kept.host);
      }
      continue;
    }
    if (matched.length === 0) continue;
    activeKeys.add(item.itemKey);

    let mount = mountedBadges.get(item.itemKey);
    if (!mount) {
      mount = createShadowMount("span", BADGE_HOST_ATTR, item.itemKey);
      mountedBadges.set(item.itemKey, mount);
    }
    // Sites re-render rows often; move the existing badge instead of remounting it.
    if (mount.host.previousElementSibling !== item.anchor) item.anchor.after(mount.host);

    renderInMount(mount, state, [matched], () => (
      <StatusBadge
        threads={matched}
        appearance={state.appearance}
        openTarget={state.settings.openTarget}
        resolveEndpointUrl={(envId) => endpointUrlForEnvironment(state, envId)}
        canWatchForEnvironment={(envId) => canWatchForEnvironment(state, envId)}
        onOpenUrl={openExtensionUrl}
        onToggleWatch={handleToggleWatch}
      />
    ));
  }

  for (const key of mountedBadges.keys()) {
    if (!activeKeys.has(key)) unmountEntry(mountedBadges, key);
  }
  return missing;
}

async function fetchBadges(
  items: ReadonlyArray<ListSurfaceItem>,
  state: ExtensionPublicState,
): Promise<void> {
  const pending = items.filter((item) => !badgeKeysInFlight.has(cacheKeyFor(item.query, state)));
  if (pending.length === 0) return;
  const keys = pending.map((item) => cacheKeyFor(item.query, state));
  for (const key of keys) badgeKeysInFlight.add(key);
  try {
    await lookUpBadges(items, pending, keys, state);
  } finally {
    for (const key of keys) badgeKeysInFlight.delete(key);
  }
}

async function lookUpBadges(
  items: ReadonlyArray<ListSurfaceItem>,
  pending: ReadonlyArray<ListSurfaceItem>,
  keys: ReadonlyArray<string>,
  state: ExtensionPublicState,
): Promise<void> {
  const cached = await sendBg<
    | { readonly ok: true; readonly matches: Readonly<Record<string, Cards>> }
    | { readonly ok: false }
  >({ type: "cachedMatches", keys: keys.map(listCacheKey) });
  if (cached && cached.ok) {
    for (const key of keys) {
      const cards = cached.matches[listCacheKey(key)];
      // The worker cache can be older than what is on screen; it only fills gaps.
      if (cards && !badgeMatches.has(key)) badgeMatches.set(key, cards);
    }
    renderBadges(items, state);
  }

  const response = await sendBg<MatchBatchResponse | { readonly ok: false }>({
    type: "matchBatch",
    items: pending.map((item) => ({ itemKey: item.itemKey, query: item.query })),
    includeArchived: state.settings.includeArchived,
    includeSubagents: state.settings.includeSubagents,
    limitPerItem: 6,
  });
  // A failed lookup counts as "no threads" until the next full refresh, so it never retries per DOM change.
  const matches = response && response.ok ? response.matches : {};
  for (const item of pending) {
    badgeMatches.set(cacheKeyFor(item.query, state), matches[item.itemKey] ?? []);
  }
  renderBadges(items, state);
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

function detailPage(state: ExtensionPublicState): PageDetailContext | null {
  const page = detectPageContext(new URL(window.location.href), state);
  return page && page.query.kind !== "github-repo" ? page : null;
}

function collectActions(page: PageDetailContext): ReadonlyArray<ContextualAskAction> {
  return page.site === "github"
    ? collectGitHubContextualActions(document, page)
    : collectJiraContextualActions(document, page);
}

/** Network-free pass: re-attach what the site re-rendered away and draw from known results. */
function syncMounts(): void {
  const state = currentState;
  if (!state) return;
  const page = detailPage(state);
  if (page?.pageKey !== currentPage?.pageKey) {
    scheduleRefresh(0);
    return;
  }
  if (page) {
    renderPanel(page, state, false);
    const threads = pageMatches.get(cacheKeyFor(page.query, state)) ?? [];
    renderContextualActions(collectActions(page), threads, state);
  }
  const missing = renderBadges(collectListItems(new URL(window.location.href), state), state);
  if (missing.length > 0 && missingBadgeTimer === null) {
    missingBadgeTimer = setTimeout(() => {
      missingBadgeTimer = null;
      const latest = currentState;
      if (latest) void fetchBadges(missing, latest);
    }, 400);
  }
}

let refreshSequence = 0;

async function refreshCurrentPage(): Promise<void> {
  const sequence = ++refreshSequence;
  const stateResp = await sendBg<
    { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
  >({ type: "getState" });
  if (!stateResp || !stateResp.ok) return;
  const state = stateResp.data;
  currentState = state;
  renderOverlay(state);

  const url = new URL(window.location.href);
  const page = detailPage(state);
  currentPage = page;

  if (!page) {
    unmountMap(mountedPanels);
    unmountMap(mountedActions);
  } else if (!state.configured) {
    renderPanel(page, state, false);
    unmountMap(mountedActions);
  } else {
    const key = cacheKeyFor(page.query, state);
    if (!pageMatches.has(key)) {
      const cached = await sendBg<
        | { readonly ok: true; readonly matches: Readonly<Record<string, Cards>> }
        | { readonly ok: false }
      >({ type: "cachedMatches", keys: [key] });
      const hit = cached && cached.ok ? cached.matches[key] : undefined;
      if (hit) pageMatches.set(key, hit);
    }
    renderPanel(page, state, !pageMatches.has(key));
    renderContextualActions(collectActions(page), pageMatches.get(key) ?? [], state);

    const matchResp = await sendBg<MatchPageResponse | { readonly ok: false }>({
      type: "matchPage",
      query: page.query,
      includeArchived: state.settings.includeArchived,
      includeSubagents: state.settings.includeSubagents,
      limit: Math.max(state.settings.maxCardsPerPage * 2, 20),
    });
    // A newer refresh started meanwhile; its answer wins, even if this one lands later.
    if (sequence !== refreshSequence) return;
    if (matchResp && matchResp.ok) pageMatches.set(key, matchResp.threads);
    if (currentPage?.pageKey === page.pageKey) {
      renderPanel(page, state, false);
      renderContextualActions(collectActions(page), pageMatches.get(key) ?? [], state);
    }
  }

  const items = collectListItems(url, state);
  renderBadges(items, state);
  await fetchBadges(items, state);
}

function scheduleRefresh(delayMs = 250): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshCurrentPage();
  }, delayMs);
}

// The manifest and a custom Jira host registration can both inject this script into one page;
// they share one isolated world, so the second copy stays idle instead of fighting the first.
const contentScriptGlobal = globalThis as { __t3ExtensionContentScript?: true };
const alreadyRunning = contentScriptGlobal.__t3ExtensionContentScript === true;
contentScriptGlobal.__t3ExtensionContentScript = true;

if (!alreadyRunning) startContentScript();

function startContentScript(): void {
  chrome.runtime.onMessage.addListener((raw) => {
    if (!raw || typeof raw !== "object" || !("type" in raw)) return;
    const msg = raw as ExtensionPushMessage;
    if (msg.type === "stateUpdated") currentState = msg.state;
    if (document.visibilityState !== "visible") {
      pendingHiddenRefresh = true;
      return;
    }
    if (msg.type === "stateUpdated") {
      renderOverlay(msg.state);
      syncMounts();
    }
    scheduleRefresh(150);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && pendingHiddenRefresh) {
      pendingHiddenRefresh = false;
      scheduleRefresh(100);
    }
  });

  // GitHub (Turbo) and Jira re-render and navigate without page loads; keep mounts in step.
  function anyMountDetached(): boolean {
    for (const map of [mountedPanels, mountedBadges, mountedActions]) {
      for (const mount of map.values()) {
        if (!mount.host.isConnected) return true;
      }
    }
    return false;
  }

  const observer = new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      scheduleRefresh(0);
      return;
    }
    // Sites commit re-renders in a task after this frame's animation callbacks, so a removed mount
    // comes back right here, before paint. Other changes wait for the next frame.
    if (anyMountDetached()) {
      syncMounts();
      return;
    }
    if (syncFrame !== null) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = null;
      syncMounts();
    });
  });

  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("turbo:load", () => scheduleRefresh(0));
  window.addEventListener("popstate", () => scheduleRefresh(0));

  void chrome.storage.local
    .get(COLLAPSED_STORAGE_KEY)
    .then((raw) => {
      const value = raw[COLLAPSED_STORAGE_KEY];
      if (value && typeof value === "object") {
        collapsedBySite = value as Record<string, boolean>;
      }
    })
    .finally(() => scheduleRefresh(0));
}
