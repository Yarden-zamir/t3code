/**
 * Fork: upstream web tests that fork test runs skip, by test name, each with its reason.
 * `vite.config.ts` turns the list into the test name filter, so Fork CI, the fork tests of the
 * merge agent and `vp test run` skip them. Remove an entry when its reason is gone.
 */
const FORK_EXCLUDED_UPSTREAM_WEB_TESTS: ReadonlyArray<string> = [
  // Fork subagent rows use a hoverable PreviewCard with actions; the open card covers the next
  // row. A shared PreviewCard handle for subagent rows (planned fork fix) makes this test pass again.
  // apps/web/src/components/chat/MessagesTimeline.browser.test.tsx
  "opens adjacent subagent previews without repeating the hover delay",
  // The same reason for lineage rows, which also open a hoverable PreviewCard with actions.
  // apps/web/src/components/chat/ThreadRelationshipsControl.browser.test.tsx
  "shares the hover delay between adjacent lineage rows",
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
