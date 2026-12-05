import type { ContextualAskAction, ListSurfaceItem, PageDetailContext } from "./types";

const JIRA_KEY_RE = /^([A-Z][A-Z0-9_]+)-([1-9][0-9]*)$/;
const JIRA_BROWSE_RE = /\/browse\/([A-Z][A-Z0-9_]+-[1-9][0-9]*)(?:\/|$)/i;
const JIRA_ISSUES_RE = /\/issues\/([A-Z][A-Z0-9_]+-[1-9][0-9]*)(?:\/|$)/i;

export function isJiraUrl(url: URL, customJiraHosts: ReadonlyArray<string>): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  if (host.endsWith(".atlassian.net")) return true;
  return customJiraHosts.some((custom) => custom.trim().toLowerCase() === host);
}

function extractJiraKeyFromUrl(url: URL): string | null {
  const selected = url.searchParams.get("selectedIssue")?.trim().toUpperCase();
  if (selected && JIRA_KEY_RE.test(selected)) return selected;

  const browseMatch = JIRA_BROWSE_RE.exec(url.pathname);
  if (browseMatch?.[1]) {
    const key = browseMatch[1].toUpperCase();
    if (JIRA_KEY_RE.test(key)) return key;
  }

  const issuesMatch = JIRA_ISSUES_RE.exec(url.pathname);
  if (issuesMatch?.[1]) {
    const key = issuesMatch[1].toUpperCase();
    if (JIRA_KEY_RE.test(key)) return key;
  }
  return null;
}

function readJiraIssueTitle(doc: Document, key: string): string {
  const selectors = [
    "h1[data-testid='issue.views.issue-base.foundation.summary.heading']",
    "[data-testid='issue.views.issue-base.foundation.summary.heading'] h1",
    "#summary-val",
    "h1",
  ];
  for (const selector of selectors) {
    const text = doc.querySelector(selector)?.textContent?.trim();
    if (text && text.toUpperCase() !== key) return text;
  }
  return doc.title
    .replace(new RegExp(`^\\[${key}\\]\\s*`, "i"), "")
    .replace(/\s*-\s*Jira$/i, "")
    .trim();
}

export function parseJiraPageFromUrl(
  url: URL,
  customJiraHosts: ReadonlyArray<string>,
  doc?: Document,
): PageDetailContext | null {
  if (!isJiraUrl(url, customJiraHosts)) return null;
  const key = extractJiraKeyFromUrl(url);
  if (!key) return null;

  const projectKey = key.split("-")[0] ?? null;
  const title = doc ? readJiraIssueTitle(doc, key) : "";
  const canonicalUrl = `${url.origin}/browse/${key}`;

  return {
    site: "jira",
    pageKey: `jira:${url.hostname.toLowerCase()}:${key}`,
    query: {
      kind: "jira-issue",
      host: url.hostname.toLowerCase(),
      key,
      projectKey,
    },
    heading: key,
    templateKind: "issue",
    templateContext: {
      url: canonicalUrl,
      title,
      key,
    },
  };
}

export function findJiraPanelMountTarget(
  doc: Document,
): { readonly container: HTMLElement; readonly position: "prepend" | "before" | "after" } | null {
  // Jira's right container is a flex row; mount inside its single column, above "Details".
  const details = doc.querySelector<HTMLElement>(
    "[data-testid='issue-view-product-templates-views.ui.context.visible-hidden.ui.context-items']",
  );
  if (details) return { container: details, position: "before" };

  const rightColumn = doc.querySelector<HTMLElement>(
    "[data-testid='issue.views.issue-details.issue-layout.right-most-column'], #viewissuesidebar",
  );
  if (rightColumn) return { container: rightColumn, position: "prepend" };

  const summaryHeading = doc.querySelector<HTMLElement>(
    "[data-testid='issue.views.issue-base.foundation.summary.heading'], #summary-val",
  );
  if (summaryHeading?.parentElement) {
    return { container: summaryHeading.parentElement, position: "after" };
  }
  return null;
}

export function collectJiraListItems(doc: Document, url: URL): ReadonlyArray<ListSurfaceItem> {
  const items: ListSurfaceItem[] = [];
  const seen = new Set<string>();
  const host = url.hostname.toLowerCase();

  // Board cards, backlog rows, and issue navigator links carrying a Jira key.
  const candidates = doc.querySelectorAll<HTMLElement>(
    "a[href*='/browse/'], [data-testid*='card-key'], [data-issue-key]",
  );

  for (const el of candidates) {
    if (el.closest("[data-t3-ext-root]")) continue;
    // Skip the breadcrumb key of the currently opened detail panel.
    if (
      el.closest(
        "[data-testid='issue.views.issue-base.foundation.breadcrumbs.breadcrumb-current-issue-container']",
      )
    ) {
      continue;
    }

    let key: string | null = null;
    const attrKey = el.getAttribute("data-issue-key")?.trim().toUpperCase();
    if (attrKey && JIRA_KEY_RE.test(attrKey)) {
      key = attrKey;
    } else if (el instanceof HTMLAnchorElement) {
      const match = JIRA_BROWSE_RE.exec(el.pathname);
      if (match?.[1] && JIRA_KEY_RE.test(match[1].toUpperCase())) {
        key = match[1].toUpperCase();
      }
    } else {
      const text = el.textContent?.trim().toUpperCase();
      if (text && JIRA_KEY_RE.test(text)) key = text;
    }

    if (!key) continue;
    const itemKey = `jira:${host}:${key}`;
    if (seen.has(itemKey)) continue;
    seen.add(itemKey);

    items.push({
      itemKey,
      query: {
        kind: "jira-issue",
        host,
        key,
        projectKey: key.split("-")[0] ?? null,
      },
      anchor: el,
    });
  }

  return items;
}

export function collectJiraContextualActions(
  doc: Document,
  page: PageDetailContext,
): ReadonlyArray<ContextualAskAction> {
  if (page.query.kind !== "jira-issue") return [];
  const actions: ContextualAskAction[] = [];
  const comments = doc.querySelectorAll<HTMLElement>(
    "[data-testid='issue-comment-base.ui.comment.ak-comment.content'], .activity-comment",
  );
  let idx = 0;
  for (const comment of comments) {
    if (comment.closest("[data-t3-ext-root]")) continue;
    const header =
      comment.querySelector<HTMLElement>("[data-testid*='comment-header'], .action-details") ??
      comment.firstElementChild;
    if (!(header instanceof HTMLElement)) continue;
    const author = header.querySelector<HTMLElement>("a, span")?.textContent?.trim() ?? "commenter";
    const body = comment.textContent?.trim() ?? "";
    actions.push({
      actionKey: `jira-comment:${page.query.key}:${++idx}`,
      label: "Ask T3",
      templateKind: "issueComment",
      context: {
        url: page.templateContext.url,
        title: page.templateContext.title,
        key: page.query.key,
        author,
        body,
      },
      mountTarget: header,
    });
  }
  return actions;
}
