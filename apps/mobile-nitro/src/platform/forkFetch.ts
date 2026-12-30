/**
 * Fork: every JavaScript fetch of the app adds the request headers of its exact origin, such as a
 * Cloudflare Access service token. globals.ts imports this before it captures `fetch`.
 */
import { addRequestHeadersTo } from "@t3tools/client-runtime/fork/requestHeaderRules";
import { Platform } from "nitro-ui-core";

/** Only Android's fetch and sockets keep the headers at their origin, see patches/nitro-networking. */
export const SENDS_REQUEST_HEADERS = Platform.OS === "android";

/** Without the saved headers: for kitshn, where a request carries the token that it tries. */
export const plainFetch: typeof globalThis.fetch = globalThis.fetch;

if (SENDS_REQUEST_HEADERS) globalThis.fetch = addRequestHeadersTo(plainFetch);
