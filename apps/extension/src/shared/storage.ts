import {
  applyBrowserExtensionSettingsPatch,
  type BrowserExtensionSettings,
  type BrowserExtensionSettingsPatch,
  DEFAULT_BROWSER_EXTENSION_SETTINGS,
} from "@t3tools/contracts/forkExtension";

export const MAX_SAVED_ENDPOINTS = 12;
const ENDPOINTS_STORAGE_KEY = "t3ExtensionEndpointsV1";
const SETTINGS_STORAGE_KEY = "t3ExtensionSettingsV1";

export interface SavedEndpoint {
  readonly id: string;
  readonly name: string;
  readonly endpoint: string;
  readonly token: string;
  readonly scopes: ReadonlyArray<string>;
  readonly expiresAt: string | null;
  readonly environmentId: string | null;
  readonly environmentLabel: string | null;
}

export function normalizeEndpointUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error("Enter a valid T3 endpoint URL, such as http://127.0.0.1:3773.");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter a full endpoint URL, such as http://127.0.0.1:3773.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new Error("Use an HTTP or HTTPS endpoint URL without credentials, query, or hash.");
  }
  return url.href.replace(/\/+$/, "");
}

export function permissionOriginPattern(endpoint: string): string {
  return `${new URL(normalizeEndpointUrl(endpoint)).origin}/*`;
}

export async function loadSavedEndpoints(): Promise<ReadonlyArray<SavedEndpoint>> {
  const raw = await chrome.storage.local.get(ENDPOINTS_STORAGE_KEY);
  const value = raw[ENDPOINTS_STORAGE_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is SavedEndpoint =>
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as SavedEndpoint).id === "string" &&
      typeof (entry as SavedEndpoint).endpoint === "string" &&
      typeof (entry as SavedEndpoint).token === "string",
  );
}

export async function saveEndpoints(endpoints: ReadonlyArray<SavedEndpoint>): Promise<void> {
  await chrome.storage.local.set({ [ENDPOINTS_STORAGE_KEY]: [...endpoints] });
}

export async function loadCachedSettings(): Promise<BrowserExtensionSettings> {
  const raw = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const value = raw[SETTINGS_STORAGE_KEY];
  if (!value || typeof value !== "object") {
    return DEFAULT_BROWSER_EXTENSION_SETTINGS;
  }
  return applyBrowserExtensionSettingsPatch(
    DEFAULT_BROWSER_EXTENSION_SETTINGS,
    value as BrowserExtensionSettingsPatch,
  );
}

export async function saveCachedSettings(settings: BrowserExtensionSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings });
}
