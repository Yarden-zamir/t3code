/**
 * Fork: upstream web tests that fork test runs skip, by test name, each with its reason.
 * `vite.config.ts` turns the list into the test name filter, so Fork CI, the fork tests of the
 * merge agent and `vp test run` skip them. Remove an entry when its reason is gone.
 */
const FORK_EXCLUDED_UPSTREAM_WEB_TESTS: ReadonlyArray<string> = [
  // Sidebar.browser.test.tsx: both open upstream's Projects picker (SidebarProjectScopeMenu), which
  // the fork sidebar replaces with its filter menu.
  "virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons",
  "hides and restores an environment's threads and drafts from the project picker",
];

/** Matches every test name except the excluded ones. A `-t` on the command line replaces it. */
export const forkExcludedUpstreamWebTestsPattern: RegExp | undefined =
  // An empty alternation would match every name and skip every test.
  FORK_EXCLUDED_UPSTREAM_WEB_TESTS.length === 0
    ? undefined
    : new RegExp(
        `^(?!.*(?:${FORK_EXCLUDED_UPSTREAM_WEB_TESTS.map((name) =>
          name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        ).join("|")}))`,
      );
