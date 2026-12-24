import {
  ACCESS_TOKEN_PREFIX,
  KITSHN_APP_ACCESS_TOKEN_PREFIX,
  KITSHN_APP_REFRESH_TOKEN_PREFIX,
  PAIRING_CREDENTIAL_PREFIX,
} from "@t3tools/contracts/forkCredentialPrefixes";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

import { redactTurnItemUrlSecrets } from "./redactUrlSecrets.ts";

// Always on: a credential T3 issued must not reach stored threads, live output or logs. Values
// carry these prefixes, so the pattern cannot catch ordinary text.
const MASKED = "REDACTED";
const SENTINEL = "t3code-";
const PREFIXES = [
  PAIRING_CREDENTIAL_PREFIX,
  ACCESS_TOKEN_PREFIX,
  KITSHN_APP_ACCESS_TOKEN_PREFIX,
  KITSHN_APP_REFRESH_TOKEN_PREFIX,
];
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A value is dot-separated segments, as in a signed token. A dot not followed by a segment, as at
// the end of a sentence or in `..`, ends the value, here and in the stream carry below.
const SEGMENTS = "[A-Za-z0-9_~-]+(?:\\.[A-Za-z0-9_~-]+)*";
const CREDENTIAL = new RegExp(`(${PREFIXES.map(escape).join("|")})(${SEGMENTS})`, "g");
const OPEN_VALUE = new RegExp(`^(?:${SEGMENTS}\\.?)?$`);
const maskMatch = (match: string, prefix: string, value: string) =>
  value.length < 8 || value === MASKED ? match : `${prefix}${MASKED}`;

/** Replaces each credential this server issued with its prefix and `REDACTED`. */
export function maskIssuedCredentials(text: string): string {
  if (!text.includes(SENTINEL)) return text;
  return text.replace(CREDENTIAL, maskMatch);
}

/** Walks JSON-like data. Returns the same reference when nothing changed. */
function maskIssuedCredentialsDeep<T>(value: T): T {
  if (typeof value === "string") return maskIssuedCredentials(value) as T;
  if (Array.isArray(value)) {
    const next = value.map(maskIssuedCredentialsDeep);
    return (next.some((entry, index) => entry !== value[index]) ? next : value) as T;
  }
  // Only plain objects: rebuilding a class instance such as a DateTime would lose its type.
  if (
    typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    let changed = false;
    const next = Object.fromEntries(
      Object.entries(value).map(([key, entry]) => {
        const masked = maskIssuedCredentialsDeep(entry);
        if (masked !== entry) changed = true;
        return [key, masked];
      }),
    );
    return (changed ? next : value) as T;
  }
  return value;
}

/**
 * Where a credential may still be arriving at the end of `text`: a cut prefix or a running value.
 * A value that may still grow (it ends at the text end, or after one dot) is held.
 */
function openTailStart(text: string): number {
  let open = text.length;
  for (const prefix of PREFIXES) {
    const at = text.lastIndexOf(prefix);
    if (at < 0 || at >= open) continue;
    const value = text.slice(at + prefix.length);
    if (OPEN_VALUE.test(value)) open = at;
  }
  if (open < text.length) return open;
  const longest = Math.max(...PREFIXES.map((prefix) => prefix.length));
  for (let length = Math.min(longest - 1, text.length); length > 0; length -= 1) {
    const tail = text.slice(text.length - length);
    if (PREFIXES.some((prefix) => prefix.startsWith(tail))) return text.length - length;
  }
  return text.length;
}

/**
 * Masks streamed text, where a credential can be cut across chunks. Returns the text safe to send
 * now and a short carry to put before the next chunk. A running value is already masked in the
 * carry, so the carry stays near the prefix length however long the value is.
 */
export function maskStreamChunk(
  carry: string,
  chunk: string,
): { readonly ready: string; readonly carry: string } {
  const masked = maskIssuedCredentials(carry + chunk);
  const open = openTailStart(masked);
  return { ready: masked.slice(0, open), carry: masked.slice(open) };
}

/**
 * Hides issued credentials and preview URL secrets in an event before it is stored or sent. Every
 * write path runs it. What the user wrote stays as written: it is theirs to send.
 */
export function redactEventSecrets(event: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent {
  if (event.type === "turn-item.updated") {
    const item = redactTurnItemUrlSecrets(event.payload);
    const payload = item.type === "user_message" ? item : maskIssuedCredentialsDeep(item);
    return payload === event.payload ? event : { ...event, payload };
  }
  if (event.type === "message.updated" && event.payload.role !== "user") {
    const text = maskIssuedCredentials(event.payload.text);
    return text === event.payload.text ? event : { ...event, payload: { ...event.payload, text } };
  }
  return event;
}
