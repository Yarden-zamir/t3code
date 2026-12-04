import type { BrowserExtensionOpenTarget, BrowserExtensionTemplates } from "@t3tools/contracts";

export type TemplateKind = keyof BrowserExtensionTemplates;

export interface TemplateContext {
  readonly url?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly number?: number | string | null | undefined;
  readonly repo?: string | null | undefined;
  readonly key?: string | null | undefined;
  readonly author?: string | null | undefined;
  readonly body?: string | null | undefined;
  readonly checkName?: string | null | undefined;
  readonly checkUrl?: string | null | undefined;
  readonly selection?: string | null | undefined;
}

const MAX_BODY_CHARS = 1500;
const MAX_PROMPT_CHARS = 7500;

function cleanBodyText(value: string | null | undefined): string {
  if (!value) return "";
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= MAX_BODY_CHARS) return normalized;
  return `${normalized.slice(0, MAX_BODY_CHARS).trimEnd()}…`;
}

export function renderPromptTemplate(template: string, context: TemplateContext): string {
  const values: Record<string, string> = {
    url: context.url?.trim() ?? "",
    title: context.title?.trim() ?? "",
    number: context.number !== null && context.number !== undefined ? String(context.number) : "",
    repo: context.repo?.trim() ?? "",
    key: context.key?.trim() ?? "",
    author: context.author?.trim() ?? "",
    body: cleanBodyText(context.body),
    checkName: context.checkName?.trim() ?? "",
    checkUrl: context.checkUrl?.trim() || context.url?.trim() || "",
    selection: cleanBodyText(context.selection),
  };

  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, name: string) => {
    return Object.hasOwn(values, name) ? values[name]! : "";
  });

  const trimmed = rendered.trim();
  if (trimmed.length <= MAX_PROMPT_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_PROMPT_CHARS).trimEnd()}…`;
}

export function buildOpenThreadUrl(input: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly openTarget: BrowserExtensionOpenTarget;
  readonly endpointUrl: string | null;
  readonly prompt?: string | null;
}): string {
  const env = encodeURIComponent(input.environmentId);
  const thread = encodeURIComponent(input.threadId);
  const prompt = input.prompt?.trim() ?? "";

  if (input.openTarget === "web" && input.endpointUrl) {
    const base = input.endpointUrl.replace(/\/+$/, "");
    const url = new URL(`${base}/${env}/${thread}`);
    if (prompt) url.searchParams.set("prompt", prompt);
    return url.toString();
  }

  if (prompt) {
    const params = new URLSearchParams({ prompt });
    return `t3code://threads/${env}/${thread}?${params.toString()}`;
  }
  return `t3-thread://v2/${env}/${thread}`;
}

export function buildNewThreadUrl(input: {
  readonly prompt: string;
  readonly openTarget: BrowserExtensionOpenTarget;
  readonly endpointUrl: string | null;
  readonly repo?: string | null | undefined;
  readonly pr?: string | null | undefined;
}): string {
  const params = new URLSearchParams();
  if (input.pr?.trim()) {
    params.set("pr", input.pr.trim());
  } else if (input.repo?.trim()) {
    params.set("repo", input.repo.trim());
  }
  if (input.prompt.trim()) {
    params.set("prompt", input.prompt.trim());
  }

  if (input.openTarget === "web" && input.endpointUrl) {
    const base = input.endpointUrl.replace(/\/+$/, "");
    return `${base}/new?${params.toString()}`;
  }
  return `t3code://new?${params.toString()}`;
}
