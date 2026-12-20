import {
  ACCESS_TOKEN_PREFIX,
  KITSHN_APP_ACCESS_TOKEN_PREFIX,
  KITSHN_APP_REFRESH_TOKEN_PREFIX,
  type OrchestrationV2TurnItem,
  PAIRING_CREDENTIAL_PREFIX,
} from "@t3tools/contracts";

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
const CREDENTIAL = new RegExp(`(${PREFIXES.map(escape).join("|")})([A-Za-z0-9._~-]+)`, "g");
const maskMatch = (match: string, prefix: string, value: string) => {
  // A sentence can end right after a value; its period stays text.
  const core = value.replace(/\.+$/, "");
  if (core.length < 8 || core === MASKED) return match;
  return `${prefix}${MASKED}${value.slice(core.length)}`;
};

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

/** Where a credential may still be arriving at the end of `text`: a cut prefix or a running value. */
function openTailStart(text: string): number {
  let open = text.length;
  for (const prefix of PREFIXES) {
    const at = text.lastIndexOf(prefix);
    if (at >= 0 && at < open && /^[A-Za-z0-9._~-]*$/.test(text.slice(at + prefix.length))) {
      open = at;
    }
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

/** Masks every text of a turn item except what the user wrote, which is theirs to send. */
export function maskTurnItemCredentials(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  return item.type === "user_message" ? item : maskIssuedCredentialsDeep(item);
}
