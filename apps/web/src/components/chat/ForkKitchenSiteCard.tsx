// Fork: a kitshn Site, linked alone on a line of a message, as a card that opens the live Site.
import { kitchenSiteLink, type KitchenSiteLink } from "@t3tools/client-runtime/kitchen-site-link";
import { useGT } from "gt-react";
import type { Element as HastElement } from "hast";
import { GlobeIcon, RotateCwIcon } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";

/** The one link of a paragraph that holds nothing else, or null. */
const loneHref = (node: HastElement | undefined): string | null => {
  const parts = (node?.children ?? []).filter(
    (child) => !(child.type === "text" && child.value.trim() === ""),
  );
  const [only] = parts;
  if (parts.length !== 1 || only?.type !== "element" || only.tagName !== "a") return null;
  const href = only.properties.href;
  return typeof href === "string" ? href : null;
};

/**
 * The card for a paragraph that is one link to a kitshn Site of this page's zone, while the client
 * setting `kitchenSiteCards` is on. Null keeps the paragraph as it is.
 */
export function useForkKitchenSiteCard(
  node: HastElement | undefined,
  children: ReactNode,
): ReactElement | null {
  const enabled = useClientSettings((settings) => settings.kitchenSiteCards);
  if (!enabled || typeof window === "undefined") return null;
  const href = loneHref(node);
  const site = href === null ? null : kitchenSiteLink(href, window.location);
  return site === null ? null : <ForkKitchenSiteCard site={site}>{children}</ForkKitchenSiteCard>;
}

/**
 * The Site is loaded only when the person opens the card, and it goes away when they close it.
 * It runs as itself: its own origin, its own kitshn login (the person's Cloudflare Access cookie of
 * that host) and its own checks. T3 passes it nothing: no referrer, no message channel, no top
 * navigation and no permissions. The link in the header keeps T3's own way to open a link.
 */
function ForkKitchenSiteCard(props: {
  readonly site: KitchenSiteLink;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState(0);
  return (
    <div
      data-kitchen-site-card=""
      className="my-2 overflow-hidden rounded-lg border border-border bg-card"
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <GlobeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{props.children}</span>
        <code className="truncate text-muted-foreground text-xs">{props.site.hostname}</code>
        {open ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Reload the Site`}
            onClick={() => setLoad((count) => count + 1)}
          >
            <RotateCwIcon aria-hidden className="size-3.5" />
          </Button>
        ) : null}
        <Button size="xs" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? gt`Close` : gt`Open here`}
        </Button>
      </div>
      {open ? (
        <>
          <iframe
            key={load}
            title={props.site.hostname}
            src={props.site.url}
            className="block h-[560px] w-full border-border border-t bg-white"
            // oxlint-disable-next-line react/iframe-missing-sandbox -- The Site is another origin and needs its own cookie and storage. The sandbox still takes top navigation, popups that escape it and plugin content away.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer"
            allow=""
          />
          <p className="px-3 py-1.5 text-muted-foreground text-xs">
            {gt`Empty or asks you to sign in? Open the link once in your browser, sign in to kitshn there, then reload.`}
          </p>
        </>
      ) : null}
    </div>
  );
}
