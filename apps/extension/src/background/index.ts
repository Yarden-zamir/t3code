import {
  applyBrowserExtensionSettingsPatch,
  type BrowserExtensionAppearance,
  type BrowserExtensionSettings,
  type BrowserExtensionThreadCard,
  DEFAULT_BROWSER_EXTENSION_SETTINGS,
} from "@t3tools/contracts/forkExtension";
import {
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
} from "@t3tools/contracts/auth";
import {
  type EndpointSummary,
  type ExtensionPublicState,
  type ExtensionPushMessage,
  type ExtensionRequest,
  listCacheKey,
  matchCacheKey,
} from "../shared/messages";
import {
  loadCachedSettings,
  loadSavedEndpoints,
  MAX_SAVED_ENDPOINTS,
  normalizeEndpointUrl,
  permissionOriginPattern,
  saveCachedSettings,
  saveEndpoints,
  type SavedEndpoint,
} from "../shared/storage";
import {
  exchangePairingCode,
  fetchBootstrap,
  fetchMatchBatch,
  fetchMatchPage,
  fetchRecentThreads,
  postSettingsPatch,
  postWatchToggle,
  streamExtensionEvents,
} from "./api";
import {
  loadCachedAppearances,
  readCachedMatches,
  saveCachedAppearance,
  writeCachedMatches,
} from "./cache";
import { OPEN_SEND_TAB_KEY } from "../shared/sendPage";

interface RuntimeEndpointState {
  connected: boolean;
  lastError: string | null;
  appearance: BrowserExtensionAppearance | null;
  abortController: AbortController | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

const runtimeByEndpointId = new Map<string, RuntimeEndpointState>();
let endpointsCache: ReadonlyArray<SavedEndpoint> = [];
let settingsCache: BrowserExtensionSettings = DEFAULT_BROWSER_EXTENSION_SETTINGS;
let initialized = false;
let initPromise: Promise<void> | null = null;

function detectBrowserName(): string {
  const ua = navigator.userAgent;
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("Brave")) return "Brave";
  if (ua.includes("Arc")) return "Arc";
  if (ua.includes("Chrome/")) return "Chrome";
  return "Chromium";
}

function extensionVersion(): string {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return "0.1.0";
  }
}

function getRuntime(id: string): RuntimeEndpointState {
  let state = runtimeByEndpointId.get(id);
  if (!state) {
    state = {
      connected: false,
      lastError: null,
      appearance: null,
      abortController: null,
      reconnectTimer: null,
    };
    runtimeByEndpointId.set(id, state);
  }
  return state;
}

function buildPublicState(): ExtensionPublicState {
  const endpoints: EndpointSummary[] = endpointsCache.map((saved) => {
    const rt = runtimeByEndpointId.get(saved.id);
    return {
      id: saved.id,
      name: saved.name,
      endpoint: saved.endpoint,
      environmentId: saved.environmentId,
      environmentLabel: saved.environmentLabel,
      scopes: saved.scopes,
      expiresAt: saved.expiresAt,
      connected: rt?.connected ?? false,
      lastError: rt?.lastError ?? null,
    };
  });

  const primarySaved =
    endpointsCache.find((entry) => runtimeByEndpointId.get(entry.id)?.connected) ??
    endpointsCache[0] ??
    null;
  const primaryAppearance = primarySaved
    ? (runtimeByEndpointId.get(primarySaved.id)?.appearance ?? null)
    : null;

  const canWatch = endpointsCache.some((entry) => entry.scopes.includes(AuthExtensionWatchScope));
  const canEditSettings = endpointsCache.some((entry) =>
    entry.scopes.includes(AuthExtensionSettingsScope),
  );

  return {
    configured: endpointsCache.length > 0,
    endpoints,
    primaryEndpointUrl: primarySaved?.endpoint ?? null,
    appearance: primaryAppearance,
    settings: settingsCache,
    canWatch,
    canEditSettings,
  };
}

async function broadcastToTabs(message: ExtensionPushMessage): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(
      tabs
        .filter((tab) => typeof tab.id === "number")
        .map((tab) => chrome.tabs.sendMessage(tab.id!, message)),
    );
  } catch {
    // Ignore tab broadcast failures when no matching content script is loaded.
  }
}

const CUSTOM_JIRA_SCRIPT_ID = "t3-custom-jira-content";
const KEEPALIVE_ALARM_NAME = "t3-ext-refresh";

const EXTENSION_PAGE_ONLY_REQUESTS = new Set<ExtensionRequest["type"]>([
  "pairEndpoint",
  "removeEndpoint",
  "updateEndpointName",
  "updateSettings",
  "refreshAll",
]);

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function syncCustomJiraContentScripts(hosts: ReadonlyArray<string>): Promise<void> {
  if (!chrome.scripting) return;
  const candidateOrigins: string[] = [];
  for (const raw of hosts) {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!cleaned || cleaned === "github.com" || cleaned.endsWith(".atlassian.net")) continue;
    candidateOrigins.push(`https://${cleaned}/*`);
  }

  const grantedOrigins: string[] = [];
  for (const origin of candidateOrigins) {
    const allowed = await chrome.permissions.contains({ origins: [origin] }).catch(() => false);
    if (allowed) grantedOrigins.push(origin);
  }

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [CUSTOM_JIRA_SCRIPT_ID],
    });
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: [CUSTOM_JIRA_SCRIPT_ID] });
    }
    if (grantedOrigins.length > 0) {
      await chrome.scripting.registerContentScripts([
        {
          id: CUSTOM_JIRA_SCRIPT_ID,
          matches: grantedOrigins,
          js: ["content.js"],
          runAt: "document_idle",
          persistAcrossSessions: true,
        },
      ]);
    }
  } catch {
    // Ignore dynamic script registration errors when host permission is not yet granted.
  }
}

function stopEndpointStream(id: string): void {
  const rt = runtimeByEndpointId.get(id);
  if (!rt) return;
  if (rt.reconnectTimer !== null) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
  }
  if (rt.abortController) {
    rt.abortController.abort();
    rt.abortController = null;
  }
}

function startEndpointStream(saved: SavedEndpoint): void {
  stopEndpointStream(saved.id);
  const rt = getRuntime(saved.id);
  const controller = new AbortController();
  rt.abortController = controller;

  const onStreamEnded = () => {
    if (rt.abortController === controller) {
      rt.abortController = null;
    }
    if (controller.signal.aborted) return;
    rt.connected = false;
    if (rt.reconnectTimer !== null) clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = setTimeout(() => {
      rt.reconnectTimer = null;
      const stillSaved = endpointsCache.find((entry) => entry.id === saved.id);
      if (stillSaved) {
        void bootstrapEndpoint(stillSaved, true);
      }
    }, 10_000);
  };

  void streamExtensionEvents({
    endpoint: saved.endpoint,
    token: saved.token,
    signal: controller.signal,
    onEvent: (event) => {
      if (event.type === "settingsUpdated") {
        settingsCache = event.settings;
        void saveCachedSettings(event.settings);
        void syncCustomJiraContentScripts(event.settings.enabledSites.customJiraHosts);
        void broadcastToTabs({ type: "stateUpdated", state: buildPublicState() });
      } else if (event.type === "appearanceUpdated") {
        rt.appearance = event.appearance;
        void saveCachedAppearance(saved.id, event.appearance);
        void broadcastToTabs({ type: "stateUpdated", state: buildPublicState() });
      } else if (event.type === "threadsChanged") {
        void broadcastToTabs({
          type: "threadsChanged",
          environmentId: saved.environmentId ?? saved.id,
        });
      }
    },
  }).then(onStreamEnded, onStreamEnded);
}

async function bootstrapEndpoint(saved: SavedEndpoint, startStream: boolean): Promise<void> {
  const rt = getRuntime(saved.id);
  try {
    const response = await fetchBootstrap({
      endpoint: saved.endpoint,
      token: saved.token,
      label: saved.name,
      browser: detectBrowserName(),
      version: extensionVersion(),
    });
    rt.connected = true;
    rt.lastError = null;
    rt.appearance = response.appearance;
    void saveCachedAppearance(saved.id, response.appearance);
    settingsCache = response.settings;
    await saveCachedSettings(response.settings);

    const envId = response.appearance.environment.environmentId;
    const envLabel = response.appearance.environment.label;
    if (
      saved.environmentId !== envId ||
      saved.environmentLabel !== envLabel ||
      saved.scopes.join(",") !== response.scopes.join(",")
    ) {
      endpointsCache = endpointsCache.map((entry) =>
        entry.id === saved.id
          ? {
              ...entry,
              environmentId: envId,
              environmentLabel: envLabel,
              scopes: response.scopes,
            }
          : entry,
      );
      await saveEndpoints(endpointsCache);
    }
    if (startStream) {
      const updated = endpointsCache.find((entry) => entry.id === saved.id) ?? saved;
      startEndpointStream(updated);
    }
  } catch (error) {
    rt.connected = false;
    rt.lastError = error instanceof Error ? error.message : "Could not reach T3 Code.";
  }
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      endpointsCache = await loadSavedEndpoints();
      settingsCache = await loadCachedSettings();
      const cachedAppearances = await loadCachedAppearances();
      for (const entry of endpointsCache) {
        const cached = cachedAppearances[entry.id];
        if (cached) {
          const rt = getRuntime(entry.id);
          rt.appearance = cached;
          rt.connected = true;
        }
      }
      const bootstraps = Promise.allSettled(
        endpointsCache.map((entry) => bootstrapEndpoint(entry, true)),
      );
      // With a cached appearance, answer at once and let the bootstrap refresh it behind the scenes.
      if (endpointsCache.some((entry) => !cachedAppearances[entry.id])) await bootstraps;
      await syncCustomJiraContentScripts(settingsCache.enabledSites.customJiraHosts);
      if (chrome.alarms) {
        void chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
      }
      initialized = true;
    })().finally(() => {
      initPromise = null;
    });
  }
  await initPromise;
}

function mergeAndSortCards(
  lists: ReadonlyArray<ReadonlyArray<BrowserExtensionThreadCard>>,
  limit: number,
): ReadonlyArray<BrowserExtensionThreadCard> {
  const deduped = new Map<string, BrowserExtensionThreadCard>();
  for (const list of lists) {
    for (const card of list) {
      const key = `${card.environmentId}:${card.id}`;
      const existing = deduped.get(key);
      if (!existing || card.relevanceScore > existing.relevanceScore) {
        deduped.set(key, card);
      }
    }
  }
  return [...deduped.values()]
    .sort((left, right) => {
      if (right.relevanceScore !== left.relevanceScore) {
        return right.relevanceScore - left.relevanceScore;
      }
      if (right.activityAt !== left.activityAt) {
        return right.activityAt.localeCompare(left.activityAt);
      }
      return left.id.localeCompare(right.id);
    })
    .slice(0, limit);
}

async function handleRequest(message: ExtensionRequest): Promise<unknown> {
  await ensureInitialized();

  switch (message.type) {
    case "getState":
      return { ok: true, data: buildPublicState() };

    case "refreshAll": {
      await Promise.allSettled(endpointsCache.map((entry) => bootstrapEndpoint(entry, true)));
      const state = buildPublicState();
      await broadcastToTabs({ type: "stateUpdated", state });
      return { ok: true, data: state };
    }

    case "cachedMatches":
      return { ok: true, matches: await readCachedMatches(message.keys) };

    case "matchPage": {
      const includeArchived = message.includeArchived ?? settingsCache.includeArchived;
      const includeSubagents = message.includeSubagents ?? settingsCache.includeSubagents;
      const limit = message.limit ?? settingsCache.maxCardsPerPage;
      const results = await Promise.all(
        endpointsCache.map(async (entry) => {
          try {
            const cards = await fetchMatchPage(entry.endpoint, entry.token, {
              query: message.query,
              includeArchived,
              includeSubagents,
              limit,
            });
            const rt = getRuntime(entry.id);
            rt.connected = true;
            rt.lastError = null;
            return cards;
          } catch (error) {
            const rt = getRuntime(entry.id);
            rt.connected = false;
            rt.lastError = error instanceof Error ? error.message : "Lookup failed.";
            return [] as ReadonlyArray<BrowserExtensionThreadCard>;
          }
        }),
      );
      const threads = mergeAndSortCards(results, limit);
      void writeCachedMatches({
        [matchCacheKey(message.query, includeArchived, includeSubagents)]: threads,
      });
      return { ok: true, threads };
    }

    case "matchBatch": {
      if (message.items.length === 0 || endpointsCache.length === 0) {
        return { ok: true, matches: {} };
      }
      const includeArchived = message.includeArchived ?? settingsCache.includeArchived;
      const includeSubagents = message.includeSubagents ?? settingsCache.includeSubagents;
      const limitPerItem = message.limitPerItem ?? 6;
      const perEndpoint = await Promise.all(
        endpointsCache.map(async (entry) => {
          try {
            return await fetchMatchBatch(entry.endpoint, entry.token, {
              items: message.items,
              includeArchived,
              includeSubagents,
              limitPerItem,
            });
          } catch {
            return {} as Readonly<Record<string, ReadonlyArray<BrowserExtensionThreadCard>>>;
          }
        }),
      );
      const merged: Record<string, ReadonlyArray<BrowserExtensionThreadCard>> = {};
      const byCacheKey: Record<string, ReadonlyArray<BrowserExtensionThreadCard>> = {};
      for (const item of message.items) {
        const lists = perEndpoint
          .map((map) => map[item.itemKey] ?? [])
          .filter((list) => list.length > 0);
        const cards = mergeAndSortCards(lists, limitPerItem);
        byCacheKey[listCacheKey(matchCacheKey(item.query, includeArchived, includeSubagents))] =
          cards;
        if (cards.length > 0) merged[item.itemKey] = cards;
      }
      void writeCachedMatches(byCacheKey);
      return { ok: true, matches: merged };
    }

    case "recentThreads": {
      const includeArchived = message.includeArchived ?? false;
      const includeSubagents = message.includeSubagents ?? false;
      const limit = message.limit ?? 30;
      const lists = await Promise.all(
        endpointsCache.map(async (entry) => {
          try {
            return await fetchRecentThreads(entry.endpoint, entry.token, {
              search: message.search,
              includeArchived,
              includeSubagents,
              limit,
            });
          } catch {
            return [] as ReadonlyArray<BrowserExtensionThreadCard>;
          }
        }),
      );
      return { ok: true, threads: mergeAndSortCards(lists, limit) };
    }

    case "toggleWatch": {
      const target = endpointsCache.find((entry) => entry.environmentId === message.environmentId);
      if (!target) {
        return { ok: false, error: "Matching T3 Code endpoint was not found." };
      }
      if (!target.scopes.includes(AuthExtensionWatchScope)) {
        return {
          ok: false,
          error: "This pairing does not include watch permission. Re-pair with extension:watch.",
        };
      }
      const result = await postWatchToggle(target.endpoint, target.token, message.watch);
      await broadcastToTabs({
        type: "threadsChanged",
        environmentId: target.environmentId ?? target.id,
      });
      return { ok: true, data: result };
    }

    case "updateSettings": {
      settingsCache = applyBrowserExtensionSettingsPatch(settingsCache, message.patch);
      await saveCachedSettings(settingsCache);
      await Promise.allSettled(
        endpointsCache
          .filter((entry) => entry.scopes.includes(AuthExtensionSettingsScope))
          .map(async (entry) => {
            const response = await postSettingsPatch(entry.endpoint, entry.token, message.patch);
            settingsCache = response.settings;
          }),
      );
      await saveCachedSettings(settingsCache);
      await syncCustomJiraContentScripts(settingsCache.enabledSites.customJiraHosts);
      const state = buildPublicState();
      await broadcastToTabs({ type: "stateUpdated", state });
      return { ok: true, data: state };
    }

    case "pairEndpoint": {
      const normalized = normalizeEndpointUrl(message.endpoint);
      const existingById = message.id
        ? endpointsCache.find((entry) => entry.id === message.id)
        : undefined;
      if (!existingById && endpointsCache.length >= MAX_SAVED_ENDPOINTS) {
        return {
          ok: false,
          error: `You can pair at most ${MAX_SAVED_ENDPOINTS} endpoints.`,
        };
      }
      const label = message.name.trim() || new URL(normalized).host;
      const exchanged = await exchangePairingCode({
        endpoint: normalized,
        pairingCode: message.pairingCode,
        clientLabel: label,
      });
      if (!exchanged.scopes.includes(AuthExtensionReadScope)) {
        return {
          ok: false,
          error: "Pairing code did not grant extension:read permission.",
        };
      }
      const id = existingById?.id ?? crypto.randomUUID();
      const saved: SavedEndpoint = {
        id,
        name: label,
        endpoint: normalized,
        token: exchanged.accessToken,
        scopes: exchanged.scopes,
        expiresAt: exchanged.expiresAt,
        environmentId: null,
        environmentLabel: null,
      };
      endpointsCache = existingById
        ? endpointsCache.map((entry) => (entry.id === id ? saved : entry))
        : [...endpointsCache, saved];
      await saveEndpoints(endpointsCache);
      await bootstrapEndpoint(saved, true);
      const state = buildPublicState();
      await broadcastToTabs({ type: "stateUpdated", state });
      return { ok: true, data: state };
    }

    case "updateEndpointName": {
      const trimmed = message.name.trim();
      if (!trimmed) return { ok: false, error: "Display name cannot be empty." };
      endpointsCache = endpointsCache.map((entry) =>
        entry.id === message.id ? { ...entry, name: trimmed } : entry,
      );
      await saveEndpoints(endpointsCache);
      const state = buildPublicState();
      await broadcastToTabs({ type: "stateUpdated", state });
      return { ok: true, data: state };
    }

    case "removeEndpoint": {
      const target = endpointsCache.find((entry) => entry.id === message.id);
      stopEndpointStream(message.id);
      runtimeByEndpointId.delete(message.id);
      endpointsCache = endpointsCache.filter((entry) => entry.id !== message.id);
      await saveEndpoints(endpointsCache);
      if (target) {
        const origin = permissionOriginPattern(target.endpoint);
        const stillUsed = endpointsCache.some(
          (entry) => permissionOriginPattern(entry.endpoint) === origin,
        );
        if (!stillUsed) {
          await chrome.permissions.remove({ origins: [origin] }).catch(() => undefined);
        }
      }
      const state = buildPublicState();
      await broadcastToTabs({ type: "stateUpdated", state });
      return { ok: true, data: state };
    }

    case "openOptions": {
      await chrome.runtime.openOptionsPage();
      return { ok: true, data: {} };
    }

    case "openUrl": {
      if (!isSafeHttpUrl(message.url)) {
        return { ok: false, error: "Only http(s) URLs can be opened in a browser tab." };
      }
      await chrome.tabs.create({ url: message.url });
      return { ok: true, data: {} };
    }
  }
}

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  if (!rawMessage || typeof rawMessage !== "object" || !("type" in rawMessage)) {
    return false;
  }
  const request = rawMessage as ExtensionRequest;
  const extensionOriginPrefix = chrome.runtime.getURL("");
  const isExtensionPage =
    typeof sender.url === "string" && sender.url.startsWith(extensionOriginPrefix);
  if (!isExtensionPage && EXTENSION_PAGE_ONLY_REQUESTS.has(request.type)) {
    sendResponse({ ok: false, error: "Privileged action requires an extension page." });
    return false;
  }
  void handleRequest(request)
    .then((response) => sendResponse(response))
    .catch((error) =>
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "Extension request failed.",
      }),
    );
  return true;
});

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== KEEPALIVE_ALARM_NAME) return;
    void ensureInitialized().then(() =>
      Promise.allSettled(
        endpointsCache
          .filter((entry) => {
            const rt = runtimeByEndpointId.get(entry.id);
            return !rt || !rt.connected || rt.abortController === null;
          })
          .map((entry) => bootstrapEndpoint(entry, true)),
      ),
    );
  });
}

const SEND_SELECTION_MENU_ID = "t3-send-selection";
const SEND_PAGE_MENU_ID = "t3-send-page";

function createSendMenus(): void {
  void chrome.contextMenus.removeAll().then(() => {
    chrome.contextMenus.create({
      id: SEND_SELECTION_MENU_ID,
      title: "Send selection to T3",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: SEND_PAGE_MENU_ID,
      title: "Send page to T3",
      contexts: ["page", "frame", "link", "image"],
    });
  });
}

// The popup reads the page itself (the click grants activeTab), so only the tab choice travels.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== SEND_SELECTION_MENU_ID && info.menuItemId !== SEND_PAGE_MENU_ID) return;
  void chrome.storage.session.set({ [OPEN_SEND_TAB_KEY]: true });
  // openPopup must run inside the click's user gesture, so it is not awaited after other work.
  chrome.action.openPopup().catch(() => {
    if (tab?.id === undefined) return;
    void chrome.windows.create({
      url: chrome.runtime.getURL(`popup.html?tabId=${tab.id}`),
      type: "popup",
      width: 440,
      height: 600,
    });
  });
});

chrome.runtime.onInstalled.addListener((details) => {
  createSendMenus();
  if (details.reason === "install") {
    void loadSavedEndpoints().then((saved) => {
      if (saved.length === 0) {
        void chrome.runtime.openOptionsPage();
      }
    });
  }
});

void ensureInitialized();
