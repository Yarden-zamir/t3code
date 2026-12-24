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
      readonly type: "updateEndpointName";
      readonly id: string;
      readonly name: string;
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

export interface MatchPageResponse {
  readonly ok: true;
  readonly threads: ReadonlyArray<BrowserExtensionThreadCard>;
}

export interface MatchBatchResponse {
  readonly ok: true;
  readonly matches: Readonly<Record<string, ReadonlyArray<BrowserExtensionThreadCard>>>;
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

export interface RecentThreadsResponse {
  readonly ok: true;
  readonly threads: ReadonlyArray<BrowserExtensionThreadCard>;
}

export interface ErrorResponse {
  readonly ok: false;
  readonly error: string;
}

export interface GenericOkResponse<T = Record<string, unknown>> {
  readonly ok: true;
  readonly data: T;
}
