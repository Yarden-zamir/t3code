import { cfApp, defineApp, subscribe } from "kitshn";

// Fork: the Android APK mirror on apk.<zone> (scripts/apk-mirror/worker.js), public.
export default defineApp(
  cfApp({
    main: "scripts/apk-mirror/worker.js",
    compatibilityDate: "2026-10-01",
    env: { REPO: "Yarden-zamir/t3code" },
    hostname: "apk",
    subscriptions: {
      // The signed Mac app of a release. See docs/fork/operations.md "Mac app".
      mac_app: subscribe({
        on: "github.tagged",
        // Only a test tag for now. The macOS job of Fork Release still builds the real releases, and
        // the files of two builders in one release would not fit each other.
        where: { match: { tag: "mac-test-v*" } },
        runOn: "place:os-macos",
        run: 'scripts/fork-mac-build.sh "$KITSHN_SHA" "$KITSHN_TAG"',
        // The card "T3 Code signing keys". Agents need the owner to read it.
        secrets: ["51be6bb5-1683-42d4-b12b-fd067b7831ad"],
        // In this order. The apps look for nightly-mac.yml first, so it goes last.
        files: [
          "release-publish/*.dmg",
          "release-publish/*.zip",
          "release-publish/*.blockmap",
          "release-publish/nightly-mac.yml",
        ],
        // The macOS updater offers only the newest nightly.
        concurrency: { mode: "cancel-previous" },
        timeout: "1h",
        fallback: "fork-release-mac.yml",
      }),
    },
  }),
);
