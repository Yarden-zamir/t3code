import type {
  BrowserExtensionOpenTarget,
  BrowserExtensionTemplates,
  BrowserExtensionThreadCard,
} from "@t3tools/contracts";
import { PlusIcon, SearchIcon, SendIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  buildNewThreadUrl,
  buildOpenThreadUrl,
  renderPromptTemplate,
  type TemplateContext,
  type TemplateKind,
} from "../shared/templates";

export interface AskT3Props {
  readonly label?: string;
  readonly compact?: boolean;
  readonly templateKind: TemplateKind;
  readonly templates: BrowserExtensionTemplates;
  readonly context: TemplateContext;
  readonly relatedThreads: ReadonlyArray<BrowserExtensionThreadCard>;
  readonly openTarget: BrowserExtensionOpenTarget;
  readonly endpointUrl: string | null;
  readonly resolveEndpointUrl?: ((environmentId: string) => string | null) | undefined;
  readonly newThreadRepo?: string | null | undefined;
  readonly newThreadPr?: string | null | undefined;
  readonly onSearchRecent: (query: string) => Promise<ReadonlyArray<BrowserExtensionThreadCard>>;
  readonly onOpenUrl: (url: string) => void;
}

export function AskT3Menu({
  label = "Ask T3",
  compact = false,
  templateKind,
  templates,
  context,
  relatedThreads,
  openTarget,
  endpointUrl,
  resolveEndpointUrl,
  newThreadRepo,
  newThreadPr,
  onSearchRecent,
  onOpenUrl,
}: AskT3Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [recentThreads, setRecentThreads] = useState<ReadonlyArray<BrowserExtensionThreadCard>>([]);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      void onSearchRecent(search)
        .then((threads) => {
          if (!cancelled) setRecentThreads(threads);
        })
        .catch(() => {
          if (!cancelled) setRecentThreads([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search, onSearchRecent]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const path = event.composedPath();
      if (containerRef.current && !path.includes(containerRef.current)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const prompt = renderPromptTemplate(templates[templateKind], context);

  const openExistingThread = (thread: BrowserExtensionThreadCard) => {
    setOpen(false);
    onOpenUrl(
      buildOpenThreadUrl({
        environmentId: thread.environmentId,
        threadId: thread.id,
        openTarget,
        endpointUrl: resolveEndpointUrl ? resolveEndpointUrl(thread.environmentId) : endpointUrl,
        prompt,
      }),
    );
  };

  const openNewThread = () => {
    setOpen(false);
    onOpenUrl(
      buildNewThreadUrl({
        prompt,
        openTarget,
        endpointUrl,
        repo: newThreadRepo,
        pr: newThreadPr,
      }),
    );
  };

  const relatedKeys = new Set(relatedThreads.map((t) => `${t.environmentId}:${t.id}`));
  const filteredRecent = recentThreads.filter(
    (t) => !relatedKeys.has(`${t.environmentId}:${t.id}`),
  );

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((current) => !current);
        }}
        className={`inline-flex items-center gap-1 rounded-md border border-border bg-card font-medium text-foreground shadow-xs transition-colors hover:bg-muted ${
          compact ? "px-1.5 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
        }`}
      >
        <SendIcon aria-hidden className={compact ? "size-3" : "size-3.5"} />
        <span>{label}</span>
      </button>

      {open ? (
        <div className="absolute right-0 top-full z-50 mt-1.5 w-80 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
          <div className="border-b border-border/60 p-2">
            <button
              type="button"
              onClick={openNewThread}
              className="flex w-full items-center gap-2 rounded-md bg-primary px-2.5 py-1.5 text-left text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <PlusIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">New T3 thread (prefilled composer)</span>
            </button>
          </div>

          <div className="border-b border-border/60 p-2">
            <div className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1">
              <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search any thread…"
                className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                autoFocus
              />
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto p-1.5">
            {relatedThreads.length > 0 && !search.trim() ? (
              <div className="mb-1.5">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Related threads
                </div>
                {relatedThreads.map((thread) => (
                  <button
                    key={`${thread.environmentId}:${thread.id}`}
                    type="button"
                    onClick={() => openExistingThread(thread)}
                    className="flex w-full flex-col rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted"
                  >
                    <span className="truncate text-xs font-medium text-foreground">
                      {thread.title}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {thread.projectTitle}
                      {thread.branch ? ` · ${thread.branch}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            <div>
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {search.trim() ? "Matching threads" : "Recent threads"}
              </div>
              {loading ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">Loading threads…</p>
              ) : filteredRecent.length === 0 ? (
                <p className="px-2 py-2 text-xs text-muted-foreground">No threads found.</p>
              ) : (
                filteredRecent.map((thread) => (
                  <button
                    key={`${thread.environmentId}:${thread.id}`}
                    type="button"
                    onClick={() => openExistingThread(thread)}
                    className="flex w-full flex-col rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted"
                  >
                    <span className="truncate text-xs font-medium text-foreground">
                      {thread.title}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {thread.projectTitle}
                      {thread.branch ? ` · ${thread.branch}` : ""}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
