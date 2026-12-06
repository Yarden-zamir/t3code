import type { TemplateContext } from "./templates";

/** storage.session key: the next popup opens on the Send tab (set by the right-click menu). */
export const OPEN_SEND_TAB_KEY = "t3ExtensionOpenSendTabV1";

const MAX_EXCERPT_CHARS = 4000;

export interface PageForSend {
  readonly url: string;
  readonly title: string;
  readonly selection: string;
  readonly excerpt: string;
}

function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/** The selection wins; without one, a cut excerpt of the page's main text stands in. */
export function sendTemplateContext(page: PageForSend): TemplateContext {
  const selection = page.selection.trim()
    ? quote(page.selection)
    : page.excerpt.trim()
      ? `Page excerpt:\n${quote(page.excerpt)}`
      : "";
  return { url: page.url, title: page.title || page.url, selection };
}

/**
 * Reads the tab through activeTab, which the popup or the right-click menu grants. Pages that
 * forbid scripts (chrome://, the Web Store) still send their URL and title.
 */
export async function readPageForSend(tab: chrome.tabs.Tab): Promise<PageForSend | null> {
  if (tab.id === undefined || !tab.url) return null;
  const base = { url: tab.url, title: tab.title ?? "", selection: "", excerpt: "" };
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const main = document.querySelector<HTMLElement>("main, article, [role='main']");
        return {
          selection: window.getSelection()?.toString() ?? "",
          excerpt: (main ?? document.body)?.innerText ?? "",
        };
      },
    });
    const result = frame?.result;
    if (!result) return base;
    return {
      ...base,
      selection: result.selection,
      excerpt: result.excerpt.slice(0, MAX_EXCERPT_CHARS),
    };
  } catch {
    return base;
  }
}
