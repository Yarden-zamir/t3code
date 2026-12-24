import type { BrowserExtensionMatchQuery } from "@t3tools/contracts/forkExtension";
import type { ContextualAskAction, ListSurfaceItem, PageDetailContext } from "./types";

const REPO_SEGMENT = "[A-Za-z0-9_.-]+";
const PR_PATH_RE = new RegExp(`^/(${REPO_SEGMENT}/${REPO_SEGMENT})/pull/(\\d+)(?:/|$)`);
const ISSUE_PATH_RE = new RegExp(`^/(${REPO_SEGMENT}/${REPO_SEGMENT})/issues/(\\d+)(?:/|$)`);
const TREE_PATH_RE = new RegExp(`^/(${REPO_SEGMENT}/${REPO_SEGMENT})/tree/(.+?)/?$`);
const COMPARE_PATH_RE = new RegExp(`^/(${REPO_SEGMENT}/${REPO_SEGMENT})/compare/(.+?)/?$`);
const REPO_ROOT_RE = new RegExp(`^/(${REPO_SEGMENT}/${REPO_SEGMENT})(?:/(?:pulls|issues)?)?/?$`);

const NON_REPO_ROOTS = new Set([
  "settings",
  "notifications",
  "explore",
  "marketplace",
  "pulls",
  "issues",
  "organizations",
  "orgs",
  "topics",
  "search",
  "sponsors",
  "login",
  "signup",
  "features",
  "enterprise",
  "pricing",
  "new",
]);

function isRepoSlug(slug: string): boolean {
  const [owner] = slug.split("/");
  return Boolean(owner && !NON_REPO_ROOTS.has(owner.toLowerCase()));
}

export function isGitHubUrl(url: URL): boolean {
  return url.protocol === "https:" && url.hostname.toLowerCase() === "github.com";
}

function readGitHubPrHeadBranch(doc: Document): string | null {
  const selectors = [
    ".gh-header-meta .head-ref a",
    ".gh-header-meta .head-ref",
    "[data-testid='head-ref']",
    "clipboard-copy[aria-label*='branch' i]",
  ];
  for (const selector of selectors) {
    const el = doc.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const raw =
      el.tagName.toLowerCase() === "clipboard-copy" ? el.getAttribute("value") : el.textContent;
    const text = raw?.trim();
    if (text && text.length <= 256) {
      // Strip leading `forkOwner:` prefix when GitHub displays a cross-repo fork branch.
      const colonIdx = text.indexOf(":");
      return colonIdx > 0 ? text.slice(colonIdx + 1).trim() : text;
    }
  }
  return null;
}

function readGitHubTitle(doc: Document): string {
  const selectors = [
    ".gh-header-title .js-issue-title",
    "bdi.js-issue-title",
    "[data-testid='issue-title']",
    "h1 bdi",
    "h1",
  ];
  for (const selector of selectors) {
    const text = doc.querySelector(selector)?.textContent?.trim();
    if (text) return text;
  }
  return doc.title
    .replace(/\s*·\s*Pull Request.*$/i, "")
    .replace(/\s*·\s*Issue.*$/i, "")
    .trim();
}

export function parseGitHubPageFromUrl(url: URL, doc?: Document): PageDetailContext | null {
  if (!isGitHubUrl(url)) return null;

  const prMatch = PR_PATH_RE.exec(url.pathname);
  if (prMatch && isRepoSlug(prMatch[1]!)) {
    const repository = prMatch[1]!.toLowerCase();
    const number = Number.parseInt(prMatch[2]!, 10);
    const headBranch = doc ? readGitHubPrHeadBranch(doc) : null;
    const title = doc ? readGitHubTitle(doc) : "";
    const canonicalUrl = `https://github.com/${repository}/pull/${number}`;
    const query: BrowserExtensionMatchQuery = {
      kind: "github-pr",
      host: "github.com",
      repository,
      number,
      headBranch,
      title: title || null,
    };
    return {
      site: "github",
      pageKey: `gh-pr:${repository}#${number}:${headBranch ?? ""}`,
      query,
      heading: `PR #${number}`,
      templateKind: "pr",
      templateContext: {
        url: canonicalUrl,
        title,
        number,
        repo: repository,
      },
      newThreadRepo: repository,
      newThreadPr: `${repository}#${number}`,
    };
  }

  const issueMatch = ISSUE_PATH_RE.exec(url.pathname);
  if (issueMatch && isRepoSlug(issueMatch[1]!)) {
    const repository = issueMatch[1]!.toLowerCase();
    const number = Number.parseInt(issueMatch[2]!, 10);
    const title = doc ? readGitHubTitle(doc) : "";
    const canonicalUrl = `https://github.com/${repository}/issues/${number}`;
    return {
      site: "github",
      pageKey: `gh-issue:${repository}#${number}`,
      query: {
        kind: "github-issue",
        host: "github.com",
        repository,
        number,
        title: title || null,
      },
      heading: `Issue #${number}`,
      templateKind: "issue",
      templateContext: {
        url: canonicalUrl,
        title,
        number,
        repo: repository,
        key: `${repository}#${number}`,
      },
      newThreadRepo: repository,
    };
  }

  const treeMatch = TREE_PATH_RE.exec(url.pathname);
  if (treeMatch && isRepoSlug(treeMatch[1]!)) {
    const repository = treeMatch[1]!.toLowerCase();
    const branch = decodeURIComponent(treeMatch[2]!);
    return {
      site: "github",
      pageKey: `gh-branch:${repository}@${branch}`,
      query: {
        kind: "github-branch",
        host: "github.com",
        repository,
        branch,
      },
      heading: branch,
      templateKind: "issue",
      templateContext: {
        url: url.href,
        title: `${repository} (${branch})`,
        repo: repository,
        key: branch,
      },
      newThreadRepo: repository,
    };
  }

  const compareMatch = COMPARE_PATH_RE.exec(url.pathname);
  if (compareMatch && isRepoSlug(compareMatch[1]!)) {
    const repository = compareMatch[1]!.toLowerCase();
    const rawRange = decodeURIComponent(compareMatch[2]!);
    const parts = rawRange.split("...");
    const head = (parts[parts.length - 1] ?? rawRange).split(":").pop()?.trim();
    if (head) {
      return {
        site: "github",
        pageKey: `gh-branch:${repository}@${head}`,
        query: {
          kind: "github-branch",
          host: "github.com",
          repository,
          branch: head,
        },
        heading: head,
        templateKind: "issue",
        templateContext: {
          url: url.href,
          title: `${repository} (${head})`,
          repo: repository,
          key: head,
        },
        newThreadRepo: repository,
      };
    }
  }

  const repoMatch = REPO_ROOT_RE.exec(url.pathname);
  if (repoMatch && isRepoSlug(repoMatch[1]!)) {
    const repository = repoMatch[1]!.toLowerCase();
    return {
      site: "github",
      pageKey: `gh-repo:${repository}`,
      query: {
        kind: "github-repo",
        host: "github.com",
        repository,
      },
      heading: repository,
      templateKind: "issue",
      templateContext: {
        url: `https://github.com/${repository}`,
        title: repository,
        repo: repository,
        key: repository,
      },
      newThreadRepo: repository,
    };
  }

  return null;
}

const SIDEBAR_HEADINGS = new Set(["Reviewers", "Assignees", "Labels"]);

// GitHub ships new PR and issue layouts without stable ids. Their metadata sidebar always
// carries these headings, so find one and climb to the column that sits beside the main one.
function findSidebarColumnByHeading(doc: Document): HTMLElement | null {
  const heading = [...doc.querySelectorAll<HTMLElement>("h2, h3, h4, summary, button")].find((el) =>
    SIDEBAR_HEADINGS.has(el.textContent?.trim() ?? ""),
  );
  if (!heading) return null;
  let node: HTMLElement = heading;
  while (node.parentElement && node.parentElement !== doc.body) {
    const parent = node.parentElement;
    if (
      isRowLayout(parent) &&
      parent.getBoundingClientRect().width > node.getBoundingClientRect().width * 1.8
    ) {
      return verticalContainerOf(node, heading);
    }
    node = parent;
  }
  return null;
}

function isRowLayout(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  return (
    style.display.includes("grid") ||
    (style.display.includes("flex") && style.flexDirection.startsWith("row"))
  );
}

// A column can itself be a row (GitHub's pane wrapper is `row-reverse`); prepending there would
// add a new column. Step down toward the heading until the container stacks its children.
function verticalContainerOf(column: HTMLElement, heading: HTMLElement): HTMLElement {
  let container = column;
  while (isRowLayout(container) || getComputedStyle(container).display === "contents") {
    const next = [...container.children].find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.contains(heading),
    );
    if (!next || next === heading) break;
    container = next;
  }
  return container;
}

export function findGitHubPanelMountTarget(
  doc: Document,
  page: PageDetailContext,
): { readonly container: HTMLElement; readonly position: "prepend" | "before" | "after" } | null {
  if (page.query.kind === "github-pr" || page.query.kind === "github-issue") {
    const sidebar = doc.querySelector<HTMLElement>(
      "#partial-discussion-sidebar, [data-testid='issue-viewer-metadata-pane']",
    );
    if (sidebar) return { container: sidebar, position: "prepend" };
    const column = findSidebarColumnByHeading(doc);
    if (column) return { container: column, position: "prepend" };
    const header = doc.querySelector<HTMLElement>("#partial-discussion-header, .gh-header");
    if (header) return { container: header, position: "after" };
  }
  if (page.query.kind === "github-branch") {
    const branchBar = doc.querySelector<HTMLElement>(
      ".file-navigation, [data-testid='repository-container-header']",
    );
    if (branchBar) return { container: branchBar, position: "after" };
  }
  return null;
}

export function collectGitHubListItems(doc: Document): ReadonlyArray<ListSurfaceItem> {
  const items: ListSurfaceItem[] = [];
  const seen = new Set<string>();
  const links = doc.querySelectorAll<HTMLAnchorElement>("a[href*='/pull/'], a[href*='/issues/']");

  for (const link of links) {
    if (link.closest("[data-t3-ext-root]")) continue;
    // Only badge primary issue/PR row titles, not breadcrumb/tab/nav links or inline mentions.
    const isRowLink =
      link.matches(
        "[data-hovercard-type='pull_request'], [data-hovercard-type='issue'], a[id^='issue_'], a[data-testid='issue-pr-title-link'], .js-navigation-open",
      ) ||
      Boolean(
        link.closest("[id^='issue_'], [data-testid='list-row-repo-name-and-number'], li.Box-row"),
      );
    if (!isRowLink) continue;

    let parsed: URL;
    try {
      parsed = new URL(link.href, "https://github.com");
    } catch {
      continue;
    }
    if (!isGitHubUrl(parsed)) continue;

    const prMatch = PR_PATH_RE.exec(parsed.pathname);
    if (prMatch && isRepoSlug(prMatch[1]!)) {
      // Skip sub-tabs like /pull/123/files or /pull/123/checks.
      if (parsed.pathname !== `/${prMatch[1]}/pull/${prMatch[2]}`) continue;
      const repository = prMatch[1]!.toLowerCase();
      const number = Number.parseInt(prMatch[2]!, 10);
      const itemKey = `gh-pr:${repository}#${number}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      items.push({
        itemKey,
        query: { kind: "github-pr", host: "github.com", repository, number },
        anchor: link,
      });
      continue;
    }

    const issueMatch = ISSUE_PATH_RE.exec(parsed.pathname);
    if (issueMatch && isRepoSlug(issueMatch[1]!)) {
      if (parsed.pathname !== `/${issueMatch[1]}/issues/${issueMatch[2]}`) continue;
      const repository = issueMatch[1]!.toLowerCase();
      const number = Number.parseInt(issueMatch[2]!, 10);
      const itemKey = `gh-issue:${repository}#${number}`;
      if (seen.has(itemKey)) continue;
      seen.add(itemKey);
      items.push({
        itemKey,
        query: { kind: "github-issue", host: "github.com", repository, number },
        anchor: link,
      });
    }
  }
  return items;
}

export function collectGitHubContextualActions(
  doc: Document,
  page: PageDetailContext,
): ReadonlyArray<ContextualAskAction> {
  const actions: ContextualAskAction[] = [];

  if (page.query.kind !== "github-pr" && page.query.kind !== "github-issue") {
    return actions;
  }

  const isPr = page.query.kind === "github-pr";
  const repo = page.query.repository;
  const num = page.query.number;

  // 1. Comments (timeline comments & PR review comments).
  const comments = doc.querySelectorAll<HTMLElement>(
    ".timeline-comment, .review-comment, [data-testid='comment-viewer-outer-box']",
  );
  let commentIndex = 0;
  for (const comment of comments) {
    if (comment.closest("[data-t3-ext-root]")) continue;
    const actionsBar = comment.querySelector<HTMLElement>(
      ".timeline-comment-actions, .review-comment-actions, [data-testid='comment-header-right-side-items']",
    );
    if (!actionsBar) continue;

    const id = comment.id || `comment-${++commentIndex}`;
    const author =
      comment
        .querySelector<HTMLElement>(".author, [data-testid='avatar-link']")
        ?.textContent?.trim() ?? "reviewer";
    const permalink =
      comment.querySelector<HTMLAnchorElement>(
        "a.js-timestamp, a[href*='#discussion_r'], a[href*='#issuecomment-']",
      )?.href ?? window.location.href;
    const body =
      comment.querySelector<HTMLElement>(".comment-body, .markdown-body")?.textContent?.trim() ??
      "";

    actions.push({
      actionKey: `gh-comment:${id}`,
      label: "Ask T3",
      templateKind: isPr ? "prComment" : "issueComment",
      context: {
        url: permalink,
        title: page.templateContext.title,
        number: num,
        repo,
        key: `${repo}#${num}`,
        author,
        body,
      },
      newThreadRepo: repo,
      newThreadPr: isPr ? `${repo}#${num}` : null,
      mountTarget: actionsBar,
    });
  }

  // 2. Failing CI check rows on PR pages.
  if (isPr) {
    const checkRows = doc.querySelectorAll<HTMLElement>(".merge-status-item");
    let checkIndex = 0;
    for (const row of checkRows) {
      if (row.closest("[data-t3-ext-root]")) continue;
      const isFailure = Boolean(
        row.querySelector(".octicon-x, .color-fg-danger, [aria-label*='fail' i]"),
      );
      if (!isFailure) continue;
      const checkName =
        row.querySelector<HTMLElement>("strong")?.textContent?.trim() ??
        row.textContent?.trim().split("\n")[0]?.trim() ??
        "CI check";
      const detailsLink = row.querySelector<HTMLAnchorElement>(
        "a.status-actions, a[href*='/runs/'], a[href*='/checks']",
      );
      const mountTarget = row.querySelector<HTMLElement>(".d-flex.flex-items-center") ?? row;
      actions.push({
        actionKey: `gh-check:${++checkIndex}:${checkName}`,
        label: "Ask T3",
        templateKind: "ciCheck",
        context: {
          url: page.templateContext.url,
          title: page.templateContext.title,
          number: num,
          repo,
          checkName,
          checkUrl: detailsLink?.href ?? page.templateContext.url,
        },
        newThreadRepo: repo,
        newThreadPr: `${repo}#${num}`,
        mountTarget,
      });
    }
  }

  return actions;
}
