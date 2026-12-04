import type {
  BrowserExtensionAppearance,
  BrowserExtensionOpenTarget,
  BrowserExtensionThreadCard,
  BrowserExtensionWatchRequest,
} from "@t3tools/contracts";
import { AppIcon } from "@t3web/components/AppIcon";
import { EyeIcon, ZapIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { summarizeListBadge } from "../shared/status";
import { buildOpenThreadUrl } from "../shared/templates";
import { ExtensionThreadCard } from "./ExtensionThreadCard";

const TONE_CLASSES = {
  info: "border-info/50 bg-info/15 text-info",
  neutral: "border-border bg-card text-foreground",
  warning: "border-warning/50 bg-warning/15 text-warning",
  input: "border-indigo-500/50 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300",
  guest: "border-guest/50 bg-guest/15 text-guest",
  error: "border-error/50 bg-error/15 text-error",
  success: "border-success/50 bg-success/15 text-success",
} as const;

export function StatusBadge({
  threads,
  appearance,
  openTarget,
  resolveEndpointUrl,
  canWatchForEnvironment,
  onOpenUrl,
  onToggleWatch,
}: {
  readonly threads: ReadonlyArray<BrowserExtensionThreadCard>;
  readonly appearance: BrowserExtensionAppearance | null;
  readonly openTarget: BrowserExtensionOpenTarget;
  readonly resolveEndpointUrl: (environmentId: string) => string | null;
  readonly canWatchForEnvironment: (environmentId: string) => boolean;
  readonly onOpenUrl: (url: string) => void;
  readonly onToggleWatch?: (
    environmentId: string,
    request: BrowserExtensionWatchRequest,
  ) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const summary = summarizeListBadge(threads);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      const path = event.composedPath();
      if (containerRef.current && !path.includes(containerRef.current)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside, true);
    return () => document.removeEventListener("mousedown", handleOutside, true);
  }, [open]);

  if (!summary) return null;

  const handleClick = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (threads.length === 1 && !event.altKey && !open) {
      setOpen(true);
      return;
    }
    setOpen((current) => !current);
  };

  return (
    <div ref={containerRef} className="relative inline-flex align-middle">
      <button
        type="button"
        data-sidebar-status={summary.label}
        data-sidebar-status-tone={summary.tone}
        onClick={handleClick}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const first = threads[0];
          if (!first) return;
          onOpenUrl(
            buildOpenThreadUrl({
              environmentId: first.environmentId,
              threadId: first.id,
              openTarget,
              endpointUrl: resolveEndpointUrl(first.environmentId),
            }),
          );
        }}
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none shadow-xs transition-opacity hover:opacity-90 ${TONE_CLASSES[summary.tone]}`}
      >
        {summary.icon === "watching" ? (
          <EyeIcon aria-hidden className="size-3 shrink-0" />
        ) : summary.icon === "idle" ? (
          <ZapIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          <AppIcon slot={`status.${summary.icon}`} className="size-3 shrink-0" />
        )}
        <span>{summary.label}</span>
        {summary.count > 1 && summary.icon !== "idle" ? (
          <span className="opacity-75">+{summary.count - 1}</span>
        ) : null}
      </button>

      {open ? (
        <div
          className="absolute left-0 top-full z-50 mt-1.5 w-[22rem] rounded-lg border border-border bg-sidebar p-2 text-sidebar-foreground shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {threads.map((card) => (
              <ExtensionThreadCard
                key={`${card.environmentId}:${card.id}`}
                card={card}
                appearance={appearance}
                openTarget={openTarget}
                endpointUrl={resolveEndpointUrl(card.environmentId)}
                canWatch={canWatchForEnvironment(card.environmentId)}
                onOpenUrl={onOpenUrl}
                onToggleWatch={onToggleWatch}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
