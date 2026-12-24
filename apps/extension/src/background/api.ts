import {
  AuthAccessTokenType,
  AuthBrowserExtensionScopes,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import type {
  BrowserExtensionBootstrapResponse,
  BrowserExtensionMatchBatchRequest,
  BrowserExtensionMatchRequest,
  BrowserExtensionSettings,
  BrowserExtensionSettingsPatch,
  BrowserExtensionStreamEvent,
  BrowserExtensionThreadCard,
  BrowserExtensionWatchRequest,
} from "@t3tools/contracts/forkExtension";

function endpointUrl(endpoint: string, pathname: string): string {
  return `${endpoint.replace(/\/+$/, "")}/${pathname.replace(/^\/+/, "")}`;
}

export class ExtensionApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseJsonError(response: Response): Promise<ExtensionApiError> {
  let message = `Request failed (${response.status}).`;
  let code: string | null = null;
  try {
    const body = (await response.json()) as Record<string, unknown>;
    if (typeof body.message === "string" && body.message.trim()) {
      message = body.message;
    } else if (typeof body.error_description === "string" && body.error_description.trim()) {
      message = body.error_description;
    } else if (typeof body.error === "string" && body.error.trim()) {
      message = body.error;
    }
    if (typeof body.code === "string") code = body.code;
    else if (typeof body.error === "string") code = body.error;
  } catch {
    // Ignore unparseable body and keep status-based message.
  }
  return new ExtensionApiError(message, response.status, code);
}

async function requestJson<T>(
  endpoint: string,
  pathname: string,
  options: {
    readonly method?: "GET" | "POST";
    readonly token: string;
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
    Accept: "application/json",
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(endpointUrl(endpoint, pathname), {
    method: options.method ?? "GET",
    headers,
    ...(body !== undefined ? { body } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    throw await parseJsonError(response);
  }
  return (await response.json()) as T;
}

export interface TokenExchangeOutcome {
  readonly accessToken: string;
  readonly scopes: ReadonlyArray<string>;
  readonly expiresAt: string | null;
}

export async function exchangePairingCode(input: {
  readonly endpoint: string;
  readonly pairingCode: string;
  readonly clientLabel: string;
}): Promise<TokenExchangeOutcome> {
  const params = new URLSearchParams({
    grant_type: AuthTokenExchangeGrantType,
    subject_token: input.pairingCode.trim(),
    subject_token_type: AuthEnvironmentBootstrapTokenType,
    requested_token_type: AuthAccessTokenType,
    scope: AuthBrowserExtensionScopes.join(" "),
    client_label: input.clientLabel.trim() || "T3 Browser Extension",
    client_device_type: "desktop",
  });

  const response = await fetch(endpointUrl(input.endpoint, "/oauth/token"), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: params.toString(),
  });
  if (!response.ok) {
    throw await parseJsonError(response);
  }
  const data = (await response.json()) as {
    readonly access_token: string;
    readonly expires_in?: number;
    readonly scope?: string;
  };
  const scopes =
    typeof data.scope === "string"
      ? data.scope.split(/\s+/).filter((token) => token.length > 0)
      : [];
  const expiresAt =
    typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null;

  return {
    accessToken: data.access_token,
    scopes,
    expiresAt,
  };
}

export async function fetchBootstrap(input: {
  readonly endpoint: string;
  readonly token: string;
  readonly label: string;
  readonly browser: string;
  readonly version: string;
}): Promise<BrowserExtensionBootstrapResponse> {
  const params = new URLSearchParams({
    label: input.label,
    browser: input.browser,
    version: input.version,
  });
  return requestJson<BrowserExtensionBootstrapResponse>(
    input.endpoint,
    `/api/extension/bootstrap?${params.toString()}`,
    { token: input.token },
  );
}

export async function fetchMatchPage(
  endpoint: string,
  token: string,
  payload: BrowserExtensionMatchRequest,
): Promise<ReadonlyArray<BrowserExtensionThreadCard>> {
  const result = await requestJson<{ readonly threads: ReadonlyArray<BrowserExtensionThreadCard> }>(
    endpoint,
    "/api/extension/threads/match",
    { method: "POST", token, body: payload },
  );
  return result.threads;
}

export async function fetchMatchBatch(
  endpoint: string,
  token: string,
  payload: BrowserExtensionMatchBatchRequest,
): Promise<Readonly<Record<string, ReadonlyArray<BrowserExtensionThreadCard>>>> {
  const result = await requestJson<{
    readonly matches: Readonly<Record<string, ReadonlyArray<BrowserExtensionThreadCard>>>;
  }>(endpoint, "/api/extension/threads/match-batch", {
    method: "POST",
    token,
    body: payload,
  });
  return result.matches;
}

export async function fetchRecentThreads(
  endpoint: string,
  token: string,
  params: {
    readonly search: string;
    readonly includeArchived: boolean;
    readonly includeSubagents: boolean;
    readonly limit: number;
  },
): Promise<ReadonlyArray<BrowserExtensionThreadCard>> {
  const qs = new URLSearchParams({
    q: params.search,
    includeArchived: params.includeArchived ? "1" : "0",
    includeSubagents: params.includeSubagents ? "1" : "0",
    limit: String(params.limit),
  });
  const result = await requestJson<{ readonly threads: ReadonlyArray<BrowserExtensionThreadCard> }>(
    endpoint,
    `/api/extension/threads/recent?${qs.toString()}`,
    { token },
  );
  return result.threads;
}

export async function postWatchToggle(
  endpoint: string,
  token: string,
  payload: BrowserExtensionWatchRequest,
): Promise<{ readonly watching: boolean }> {
  return requestJson<{ readonly watching: boolean }>(endpoint, "/api/extension/watch", {
    method: "POST",
    token,
    body: payload,
  });
}

export async function postSettingsPatch(
  endpoint: string,
  token: string,
  patch: BrowserExtensionSettingsPatch,
): Promise<{ readonly settings: BrowserExtensionSettings }> {
  return requestJson<{ readonly settings: BrowserExtensionSettings }>(
    endpoint,
    "/api/extension/settings",
    { method: "POST", token, body: patch },
  );
}

export async function streamExtensionEvents(input: {
  readonly endpoint: string;
  readonly token: string;
  readonly signal: AbortSignal;
  readonly onEvent: (event: BrowserExtensionStreamEvent) => void;
}): Promise<void> {
  const response = await fetch(endpointUrl(input.endpoint, "/api/extension/events"), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${input.token}`,
      Accept: "text/event-stream",
    },
    signal: input.signal,
  });
  if (!response.ok || !response.body) {
    throw await parseJsonError(response);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!input.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.indexOf("\n\n");
      while (separator !== -1) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const dataLines = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        if (dataLines.length > 0) {
          try {
            const parsed = JSON.parse(dataLines.join("\n")) as BrowserExtensionStreamEvent;
            input.onEvent(parsed);
          } catch {
            // Ignore malformed SSE frames.
          }
        }
        separator = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
