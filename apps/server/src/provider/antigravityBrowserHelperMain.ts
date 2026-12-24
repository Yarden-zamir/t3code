/**
 * Fork: the Antigravity browser helper as a hidden subcommand of bin.ts. Keep this file free of
 * runtime imports: the sign-in waits for it, and it must not load the server.
 */
export const ANTIGRAVITY_BROWSER_HELPER_COMMAND = "__antigravity-browser-helper";

// A type import keeps this equal to the marker that the server reads, without loading that module.
const MARKER: typeof import("./antigravityAuthSupport.ts").ANTIGRAVITY_AUTH_BROWSER_MARKER =
  "__T3_ANTIGRAVITY_AUTH_URL__";

/** Exits with 0 also when stderr is closed, because Python opens a real browser after a failure. */
export function run(url: string | undefined): void {
  process.stderr
    .on("error", () => process.exit(0))
    .write(`${MARKER}${JSON.stringify(url)}\n`, () => process.exit(0));
}
