import type {
  BrowserExtensionAppearance,
  BrowserExtensionMatchBatchItem,
  BrowserExtensionMatchQuery,
  BrowserExtensionSettings,
  BrowserExtensionSettingsPatch,
  BrowserExtensionThreadCard,
  BrowserExtensionWatchRequest,
} from "@t3tools/contracts/forkExtension";

export interface EndpointSummary {
  readonly id: string;
  readonly name: string;
  readonly endpoint: string;
  readonly environmentId: string | null;
  readonly environmentLabel: string | null;
  readonly scopes: ReadonlyArray<string>;
  readonly expiresAt: string | null;
  readonly connected: boolean;
  readonly lastError: string | null;
}

export interface ExtensionPublicState {
  readonly configured: boolean;
  readonly endpoints: ReadonlyArray<EndpointSummary>;
  readonly primaryEndpointUrl: string | null;
  readonly appearance: BrowserExtensionAppearance | null;
  readonly settings: BrowserExtensionSettings;
  readonly canWatch: boolean;
  readonly canEditSettings: boolean;
}

export function endpointUrlForEnvironment(
  state: ExtensionPublicState,
  environmentId: string,
): string | null {
  const match = state.endpoints.find((entry) => entry.environmentId === environmentId);
  return match?.endpoint ?? state.primaryEndpointUrl;
}

export function canWatchForEnvironment(
  state: ExtensionPublicState,
  environmentId: string,
): boolean {
  const match = state.endpoints.find((entry) => entry.environmentId === environmentId);
  if (!match) return state.canWatch;
  return match.scopes.includes("extension:watch");
}

export type ExtensionRequest =
  | { readonly type: "getState" }
  | {
      readonly type: "matchPage";
      readonly query: BrowserExtensionMatchQuery;
      readonly includeArchived?: boolean;
      readonly includeSubagents?: boolean;
      readonly limit?: number;
    }
  | {
      readonly type: "matchBatch";
      readonly items: ReadonlyArray<BrowserExtensionMatchBatchItem>;
      readonly includeArchived?: boolean;
      readonly includeSubagents?: boolean;
      readonly limitPerItem?: number;
    }
  | {
      readonly type: "recentThreads";
      readonly search: string;
      readonly includeArchived?: boolean;
      readonly includeSubagents?: boolean;
      readonly limit?: number;
    }
  | {
      readonly type: "toggleWatch";
      readonly environmentId: string;
      readonly watch: BrowserExtensionWatchRequest;
    }
  | {
      readonly type: "updateSettings";
      readonly patch: BrowserExtensionSettingsPatch;
    }
  | {
      readonly type: "pairEndpoint";
      readonly id?: string;
      readonly name: string;
      readonly endpoint: string;
      readonly pairingCode: string;
    }
  | {
      readonly type: "removeEndpoint";
      readonly id: string;
    }
  | { readonly type: "cachedMatches"; readonly keys: ReadonlyArray<string> }
  | { readonly type: "refreshAll" }
  | { readonly type: "openOptions" }
  | { readonly type: "openUrl"; readonly url: string };

export type ExtensionPushMessage =
  | { readonly type: "stateUpdated"; readonly state: ExtensionPublicState }
  | { readonly type: "threadsChanged"; readonly environmentId: string };

type Cards = ReadonlyArray<BrowserExtensionThreadCard>;

interface ResponseBodies {
  readonly getState: { readonly data: ExtensionPublicState };
  readonly refreshAll: { readonly data: ExtensionPublicState };
  readonly updateSettings: { readonly data: ExtensionPublicState };
  readonly pairEndpoint: { readonly data: ExtensionPublicState };
  readonly removeEndpoint: { readonly data: ExtensionPublicState };
  readonly matchPage: { readonly threads: Cards };
  readonly recentThreads: { readonly threads: Cards };
  readonly matchBatch: { readonly matches: Readonly<Record<string, Cards>> };
  readonly cachedMatches: { readonly matches: Readonly<Record<string, Cards>> };
  readonly toggleWatch: unknown;
  readonly openOptions: unknown;
  readonly openUrl: unknown;
}

/** Asks the background worker. */
export function sendBg<R extends ExtensionRequest>(
  request: R,
): Promise<
  | ({ readonly ok: true } & ResponseBodies[R["type"]])
  | { readonly ok: false; readonly error?: string }
> {
  return chrome.runtime.sendMessage(request);
}

export async function toggleWatch(
  environmentId: string,
  watch: BrowserExtensionWatchRequest,
): Promise<void> {
  const response = await sendBg({ type: "toggleWatch", environmentId, watch });
  if (!response || !response.ok) {
    throw new Error(response?.error ?? "Failed to update watch status.");
  }
}

export function matchCacheKey(
  query: BrowserExtensionMatchQuery,
  includeArchived: boolean,
  includeSubagents: boolean,
): string {
  return `${JSON.stringify(query)}|${includeArchived ? "a" : ""}${includeSubagents ? "s" : ""}`;
}

/** List badges ask for fewer cards than the page panel, so their cache entries stay apart. */
export function listCacheKey(key: string): string {
  return `list:${key}`;
}
