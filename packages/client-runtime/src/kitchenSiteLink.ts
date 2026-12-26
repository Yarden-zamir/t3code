// Fork: which links of a chat message may show a Kitchen Site inline (kitshn Sites in a T3 chat).

/** A link that may open as a live card: the Site's own address, unchanged. */
export interface KitchenSiteLink {
  readonly url: string;
  readonly hostname: string;
}

/** Where the T3 page itself was loaded from: `location` in a browser. */
export interface PageLocation {
  readonly protocol: string;
  readonly hostname: string;
}

const zoneOf = (hostname: string): string | null => {
  const dot = hostname.indexOf(".");
  const zone = dot <= 0 ? "" : hostname.slice(dot + 1);
  // A zone of one label (`com`) would admit every site of that top-level domain.
  return zone.includes(".") ? zone : null;
};

/**
 * The Site of `href` when the T3 page (`t3-<machine>.<zone>`, K-1208) and the link share the
 * zone over https, so a framed Site gets the person's own Access cookie. Everything else keeps
 * the plain link. The zone is compared as exact text, never by substring.
 */
export function kitchenSiteLink(href: string, page: PageLocation): KitchenSiteLink | null {
  if (page.protocol !== "https:") return null;
  const zone = zoneOf(page.hostname.toLowerCase());
  if (zone === null) return null;
  const url = URL.parse(href);
  if (url === null || url.protocol !== "https:" || url.port !== "") return null;
  if (url.username !== "" || url.password !== "") return null;
  const hostname = url.hostname.toLowerCase();
  const dot = hostname.indexOf(".");
  if (dot <= 0 || hostname.slice(dot + 1) !== zone) return null;
  const label = hostname.slice(0, dot);
  // The admin host and T3 servers refuse frames; they stay links.
  if (label === "kitshn" || label.startsWith("t3-") || hostname === page.hostname.toLowerCase())
    return null;
  return { url: url.href, hostname };
}
