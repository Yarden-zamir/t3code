/**
 * Fork: which addresses belong to a kitshn. A device token stays with the kitshn that made it.
 *
 * It needs the list of public suffixes (258 KB in a web build), so the web app loads this file only when the
 * desktop app uses a device token.
 */
import { kitshnHostOf } from "@t3tools/contracts/machineMap";
import { getDomain } from "tldts";

import {
  type CloudflareAccessServiceToken,
  cloudflareAccessServiceToken,
} from "../connection/requestHeaders.ts";
import { requestHeaderRules } from "./requestHeaderRules.ts";

/** An `https:` host without the dot that a full DNS name can end with. */
const secureHost = (address: string): string | null => {
  const url = URL.parse(address);
  return url?.protocol === "https:" ? url.hostname.replace(/\.$/, "") : null;
};

/**
 * The DNS zone below the first label of `host`, or null. A public suffix such as `co.uk` or
 * `trycloudflare.com` is no zone: its names belong to different people.
 */
const zoneOf = (host: string): string | null => {
  const zone = host.slice(host.indexOf(".") + 1);
  const domain = getDomain(host, { allowPrivateDomains: true });
  return domain !== null && (zone === domain || zone.endsWith(`.${domain}`)) ? zone : null;
};

/**
 * Whether `origin` is an `https:` address of the kitshn at `kitshnUrl` (`kitshn.<zone>`): on its own
 * host, or in its zone.
 */
export const sameKitshnZone = (origin: string, kitshnUrl: string): boolean => {
  const host = secureHost(origin);
  const kitshn = secureHost(kitshnUrl);
  if (host === null || kitshn === null) return false;
  if (host === kitshn) return true;
  const zone = zoneOf(kitshn);
  return zone !== null && host.endsWith(`.${zone}`);
};

/** The origin of `url` if the token of the kitshn at `kitshnUrl` may go there, or null. */
export const deviceTokenOrigin = (url: string, kitshnUrl: string): string | null =>
  sameKitshnZone(url, kitshnUrl) ? new URL(url).origin : null;

/**
 * The device machine list of the zone of `origin`, or null. Only the names that kitshn gives its
 * hosts (`t3-<machine>.<zone>`, `kitshn.<zone>`) tell the zone of a kitshn.
 */
export const deviceMachinesUrl = (origin: string): string | null => {
  const host = secureHost(origin);
  if (host === null || zoneOf(host) === null) return null;
  const [name = ""] = host.split(".");
  if (name !== "kitshn" && !(name.startsWith("t3-") && name.length > "t3-".length)) return null;
  return `https://${kitshnHostOf(host)}/device/machines`;
};

/** The saved token of `origin`, or null. */
export const savedToken = (origin: string): CloudflareAccessServiceToken | null =>
  cloudflareAccessServiceToken(
    requestHeaderRules().find((rule) => rule.origin === origin)?.headers ?? [],
  );

/** The same id with another secret is another token. */
export const isSameToken = (
  left: CloudflareAccessServiceToken | null,
  right: CloudflareAccessServiceToken | null,
): boolean => left?.clientId === right?.clientId && left?.clientSecret === right?.clientSecret;

/** The addresses of the kitshn at `machinesUrl` that hold `token`. */
export const originsWithToken = (
  machinesUrl: string,
  token: CloudflareAccessServiceToken | null,
): Set<string> =>
  new Set(
    requestHeaderRules()
      .map((rule) => rule.origin)
      .filter(
        (origin) =>
          token !== null &&
          sameKitshnZone(origin, machinesUrl) &&
          isSameToken(savedToken(origin), token),
      ),
  );
