/**
 * Fork: every JavaScript fetch of the app adds the request headers of its exact origin, such as a
 * Cloudflare Access service token. globals.ts imports this before it captures `fetch`.
 */
import { addRequestHeadersTo } from "@t3tools/client-runtime/fork/requestHeaderRules";

/** Without the saved headers: for kitshn, where a request carries the token that it tries. */
export const plainFetch: typeof globalThis.fetch = globalThis.fetch;

globalThis.fetch = addRequestHeadersTo(plainFetch);
