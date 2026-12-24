import type { BrowserExtensionMatchQuery } from "@t3tools/contracts/forkExtension";
import type { TemplateContext, TemplateKind } from "../shared/templates";

export interface PageDetailContext {
  readonly site: "github" | "jira";
  readonly pageKey: string;
  readonly query: BrowserExtensionMatchQuery;
  readonly heading: string;
  readonly templateKind: TemplateKind;
  readonly templateContext: TemplateContext;
  readonly newThreadRepo?: string | null;
  readonly newThreadPr?: string | null;
}

export interface ListSurfaceItem {
  readonly itemKey: string;
  readonly query: BrowserExtensionMatchQuery;
  readonly anchor: HTMLElement;
}

export interface ContextualAskAction {
  readonly actionKey: string;
  readonly label: string;
  readonly templateKind: TemplateKind;
  readonly context: TemplateContext;
  readonly newThreadRepo?: string | null;
  readonly newThreadPr?: string | null;
  readonly mountTarget: HTMLElement;
}
