import type {
  BrowserExtensionOpenTarget,
  BrowserExtensionTemplates,
} from "@t3tools/contracts/forkExtension";
import { PROMPT_LINK_MAX_PROMPT_LENGTH, promptLinkDeepLink } from "@t3tools/shared/promptLinks";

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
  if (trimmed.length <= PROMPT_LINK_MAX_PROMPT_LENGTH) return trimmed;
  return `${trimmed.slice(0, PROMPT_LINK_MAX_PROMPT_LENGTH - 1).trimEnd()}…`;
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
  const query = prompt ? `?${new URLSearchParams({ prompt }).toString()}` : "";
  const appPath = `/${env}/${thread}${query}`;

  if (input.openTarget === "web" && input.endpointUrl) {
    const base = input.endpointUrl.replace(/\/+$/, "");
    return new URL(appPath.slice(1), `${base}/`).toString();
  }

  if (prompt) {
    return promptLinkDeepLink(appPath);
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
  const appPath = `/new?${params.toString()}`;

  if (input.openTarget === "web" && input.endpointUrl) {
    const base = input.endpointUrl.replace(/\/+$/, "");
    return new URL(appPath.slice(1), `${base}/`).toString();
  }
  return promptLinkDeepLink(appPath);
}
