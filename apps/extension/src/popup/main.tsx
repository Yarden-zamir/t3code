import "../ui/initI18n";
import type {
  BrowserExtensionThreadCard,
  BrowserExtensionWatchRequest,
} from "@t3tools/contracts/forkExtension";
import {
  AlertCircleIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  canWatchForEnvironment,
  endpointUrlForEnvironment,
  type ExtensionPublicState,
  type ExtensionRequest,
  type MatchPageResponse,
  type RecentThreadsResponse,
} from "../shared/messages";
import { parseGitHubPageFromUrl } from "../sites/github";
import { parseJiraPageFromUrl } from "../sites/jira";
import type { PageDetailContext } from "../sites/types";
import {
  OPEN_SEND_TAB_KEY,
  type PageForSend,
  readPageForSend,
  sendTemplateContext,
} from "../shared/sendPage";
import { AskT3Menu, AskT3Picker } from "../ui/AskT3Menu";
import { ExtensionThreadCard } from "../ui/ExtensionThreadCard";
import { ThemeSurface } from "../ui/ShadowThemeHost";
import "../ui/styles.css";

function sendBg<T>(message: ExtensionRequest): Promise<T> {
  return chrome.runtime.sendMessage<T>(message);
}

function openUrlFromPopup(url: string): void {
  if (url.startsWith("t3code://") || url.startsWith("t3-thread://")) {
    window.open(url, "_blank");
    return;
  }
  void chrome.tabs.create({ url });
}

// The fallback window from the right-click menu names its tab; the toolbar popup uses the active one.
async function targetTab(): Promise<chrome.tabs.Tab | undefined> {
  const tabId = Number(new URLSearchParams(window.location.search).get("tabId"));
  const tabs = await chrome.tabs.query(
    Number.isInteger(tabId) && tabId > 0 ? {} : { active: true, currentWindow: true },
  );
  return Number.isInteger(tabId) && tabId > 0 ? tabs.find((tab) => tab.id === tabId) : tabs[0];
}

function PopupApp() {
  const [state, setState] = useState<ExtensionPublicState | null>(null);
  const [tab, setTab] = useState<"page" | "find" | "send">("page");
  const [pageForSend, setPageForSend] = useState<PageForSend | null>(null);
  const [pageContext, setPageContext] = useState<PageDetailContext | null>(null);
  const [pageThreads, setPageThreads] = useState<ReadonlyArray<BrowserExtensionThreadCard>>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchThreads, setSearchThreads] = useState<ReadonlyArray<BrowserExtensionThreadCard>>([]);
  const [environmentFilter, setEnvironmentFilter] = useState<string>("all");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeSubagents, setIncludeSubagents] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async (overrideArchived?: boolean, overrideSubagents?: boolean) => {
    setLoading(true);
    try {
      const stateResp = await sendBg<
        { readonly ok: true; readonly data: ExtensionPublicState } | { readonly ok: false }
      >({ type: "getState" });
      if (!stateResp || !stateResp.ok) return;
      const nextState = stateResp.data;
      setState(nextState);

      const archived = overrideArchived ?? nextState.settings.includeArchived;
      const subagents = overrideSubagents ?? nextState.settings.includeSubagents;
      if (overrideArchived === undefined) setIncludeArchived(archived);
      if (overrideSubagents === undefined) setIncludeSubagents(subagents);

      const activeTab = await targetTab();
      const activeUrl = activeTab?.url;
      if (activeTab) void readPageForSend(activeTab).then(setPageForSend);
      const openSend = (await chrome.storage.session.get(OPEN_SEND_TAB_KEY))[OPEN_SEND_TAB_KEY];
      if (openSend === true) {
        void chrome.storage.session.remove(OPEN_SEND_TAB_KEY);
        setTab("send");
      }
      let detected: PageDetailContext | null = null;
      if (activeUrl) {
        try {
          const parsed = new URL(activeUrl);
          detected =
            parseGitHubPageFromUrl(parsed) ??
            parseJiraPageFromUrl(parsed, nextState.settings.enabledSites.customJiraHosts);
        } catch {
          detected = null;
        }
      }
      setPageContext(detected);

      if (detected && nextState.configured) {
        const matchResp = await sendBg<MatchPageResponse | { readonly ok: false }>({
          type: "matchPage",
          query: detected.query,
          includeArchived: archived,
          includeSubagents: subagents,
          limit: 50,
        });
        if (matchResp && matchResp.ok) {
          setPageThreads(matchResp.threads);
        }
      } else {
        setPageThreads([]);
        if (!detected && openSend !== true) setTab("send");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) void loadData();
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [loadData]);

  useEffect(() => {
    if (tab !== "find" || !state?.configured) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void sendBg<RecentThreadsResponse | { readonly ok: false }>({
        type: "recentThreads",
        search: searchQuery,
        includeArchived,
        includeSubagents,
        limit: 40,
      }).then((resp) => {
        if (!cancelled && resp && resp.ok) {
          setSearchThreads(resp.threads);
        }
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tab, searchQuery, includeArchived, includeSubagents, state?.configured]);

  const handleToggleWatch = async (environmentId: string, watch: BrowserExtensionWatchRequest) => {
    const resp = await sendBg<
      { readonly ok: true } | { readonly ok: false; readonly error?: string }
    >({ type: "toggleWatch", environmentId, watch });
    if (!resp || !resp.ok) {
      throw new Error(resp?.error ?? "Failed to update watch status.");
    }
    await loadData(includeArchived, includeSubagents);
  };

  const handleSearchRecent = useCallback(
    async (query: string) => {
      const resp = await sendBg<RecentThreadsResponse | { readonly ok: false }>({
        type: "recentThreads",
        search: query,
        includeArchived,
        includeSubagents,
        limit: 25,
      });
      return resp && resp.ok ? resp.threads : [];
    },
    [includeArchived, includeSubagents],
  );

  const rawThreads = tab === "page" ? pageThreads : searchThreads;
  const visibleThreads =
    environmentFilter === "all"
      ? rawThreads
      : rawThreads.filter((card) => card.environmentId === environmentFilter);

  const disconnectedEndpoints = (state?.endpoints ?? []).filter((entry) => !entry.connected);

  return (
    <ThemeSurface appearance={state?.appearance ?? null} className="w-[420px] min-h-[260px]">
      <div className="flex flex-col bg-sidebar text-sidebar-foreground">
        <header className="flex items-center justify-between gap-2 border-b border-sidebar-border px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <ZapIcon aria-hidden className="size-4 text-primary" />
            <span className="text-sm font-semibold">T3 Code</span>
          </div>
          <div className="flex items-center gap-1">
            {pageContext && state?.configured ? (
              <AskT3Menu
                compact
                templateKind={pageContext.templateKind}
                templates={state.settings.templates}
                context={pageContext.templateContext}
                relatedThreads={pageThreads}
                openTarget={state.settings.openTarget}
                endpointUrl={state.primaryEndpointUrl}
                resolveEndpointUrl={(envId) => endpointUrlForEnvironment(state, envId)}
                newThreadRepo={pageContext.newThreadRepo}
                newThreadPr={pageContext.newThreadPr}
                onSearchRecent={handleSearchRecent}
                onOpenUrl={openUrlFromPopup}
              />
            ) : null}
            <button
              type="button"
              onClick={() =>
                void sendBg({ type: "refreshAll" }).then(() =>
                  loadData(includeArchived, includeSubagents),
                )
              }
              aria-label="Refresh"
              className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RefreshCwIcon aria-hidden className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={() => void chrome.runtime.openOptionsPage()}
              aria-label="Extension settings"
              className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <SettingsIcon aria-hidden className="size-3.5" />
            </button>
          </div>
        </header>

        {!state?.configured ? (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            <p className="text-xs text-muted-foreground">
              Connect your T3 Code server to see linked threads, live status, and Ask T3 on GitHub
              and Jira.
            </p>
            <button
              type="button"
              onClick={() => void chrome.runtime.openOptionsPage()}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
            >
              Connect T3 Code
            </button>
          </div>
        ) : (
          <>
            {disconnectedEndpoints.length > 0 ? (
              <div className="flex items-center justify-between gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-[11px] text-warning">
                <span className="flex items-center gap-1.5 truncate">
                  <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">
                    Offline: {disconnectedEndpoints.map((e) => e.name).join(", ")}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void chrome.runtime.openOptionsPage()}
                  className="shrink-0 underline"
                >
                  Settings
                </button>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 border-b border-sidebar-border px-3 py-2">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setTab("page")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    tab === "page"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {pageContext ? pageContext.heading : "This page"}
                </button>
                <button
                  type="button"
                  onClick={() => setTab("find")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    tab === "find"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  Find threads
                </button>
                <button
                  type="button"
                  onClick={() => setTab("send")}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    tab === "send"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <SendIcon aria-hidden className="size-3" />
                  Send page
                </button>
              </div>

              {state.endpoints.length > 1 ? (
                <select
                  value={environmentFilter}
                  onChange={(event) => setEnvironmentFilter(event.target.value)}
                  className="rounded-md border border-input bg-card px-1.5 py-0.5 text-[11px] text-foreground"
                >
                  <option value="all">All servers</option>
                  {state.endpoints.map((ep) => (
                    <option key={ep.id} value={ep.environmentId ?? ep.id}>
                      {ep.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>

            {tab === "find" ? (
              <div className="border-b border-sidebar-border px-3 py-2">
                <div className="flex items-center gap-1.5 rounded-md border border-input bg-card px-2 py-1.5">
                  <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search title, branch, PR #, or Jira key…"
                    className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                    autoFocus
                  />
                </div>
              </div>
            ) : null}

            {tab === "send" ? (
              <SendPageTab
                page={pageForSend}
                state={state}
                relatedThreads={pageThreads}
                newThreadRepo={pageContext?.newThreadRepo}
                newThreadPr={pageContext?.newThreadPr}
                onSearchRecent={handleSearchRecent}
              />
            ) : null}

            <div
              className={`flex items-center gap-3 border-b border-sidebar-border/60 px-3 py-1.5 text-[11px] text-muted-foreground ${tab === "send" ? "hidden" : ""}`}
            >
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeArchived}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setIncludeArchived(next);
                    void loadData(next, includeSubagents);
                  }}
                />
                <span>Archived</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeSubagents}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setIncludeSubagents(next);
                    void loadData(includeArchived, next);
                  }}
                />
                <span>Sub-agents</span>
              </label>
            </div>

            <div
              className={`max-h-[420px] overflow-y-auto p-2.5 ${tab === "send" ? "hidden" : ""}`}
            >
              {loading && visibleThreads.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">Loading threads…</p>
              ) : visibleThreads.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {tab === "page"
                    ? pageContext
                      ? `No threads linked to ${pageContext.heading}.`
                      : "Open a GitHub or Jira page, or switch to Find threads."
                    : "No matching threads found."}
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {visibleThreads.map((card, index) => (
                    <ExtensionThreadCard
                      key={`${card.environmentId}:${card.id}`}
                      card={card}
                      appearance={state.appearance}
                      openTarget={state.settings.openTarget}
                      endpointUrl={endpointUrlForEnvironment(state, card.environmentId)}
                      canWatch={canWatchForEnvironment(state, card.environmentId)}
                      highlighted={tab === "page" && index === 0}
                      onOpenUrl={openUrlFromPopup}
                      onToggleWatch={handleToggleWatch}
                    />
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </ThemeSurface>
  );
}

function SendPageTab({
  page,
  state,
  relatedThreads,
  newThreadRepo,
  newThreadPr,
  onSearchRecent,
}: {
  readonly page: PageForSend | null;
  readonly state: ExtensionPublicState;
  readonly relatedThreads: ReadonlyArray<BrowserExtensionThreadCard>;
  readonly newThreadRepo: string | null | undefined;
  readonly newThreadPr: string | null | undefined;
  readonly onSearchRecent: (query: string) => Promise<ReadonlyArray<BrowserExtensionThreadCard>>;
}) {
  if (!page) {
    return <p className="p-4 text-center text-xs text-muted-foreground">Reading this page…</p>;
  }
  const sendsSelection = page.selection.trim().length > 0;
  return (
    <div className="flex flex-col">
      <div className="border-b border-sidebar-border/60 px-3 py-2 text-[11px] text-muted-foreground">
        <p className="truncate font-medium text-foreground">{page.title || page.url}</p>
        <p className="truncate">{page.url}</p>
        <p className="mt-1">
          {sendsSelection
            ? `Sends your selection (${page.selection.trim().length} characters).`
            : page.excerpt.trim()
              ? "No selection: sends a short excerpt of the page. Select text first to send only that."
              : "Sends the link and the title."}
        </p>
      </div>
      <AskT3Picker
        templateKind="page"
        templates={state.settings.templates}
        context={sendTemplateContext(page)}
        relatedThreads={relatedThreads}
        openTarget={state.settings.openTarget}
        endpointUrl={state.primaryEndpointUrl}
        resolveEndpointUrl={(envId) => endpointUrlForEnvironment(state, envId)}
        newThreadRepo={newThreadRepo}
        newThreadPr={newThreadPr}
        onSearchRecent={onSearchRecent}
        onOpenUrl={openUrlFromPopup}
        // Close after the link started; closing first ends the popup before the link opens.
        onPicked={() => setTimeout(() => window.close(), 150)}
      />
    </div>
  );
}

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(<PopupApp />);
}
