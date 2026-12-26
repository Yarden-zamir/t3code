import { cfApp, defineApp, subscribe } from "kitshn";

// The signed Mac app of a release. See docs/fork/operations.md "Mac app". The number of a release
// ends with 0000. The number of a local build (scripts/fork-deploy-local.sh) never does.
const macApp = (tag: string) =>
  subscribe({
    on: "github.tagged",
    where: { match: { tag } },
    runOn: "place:os-macos",
    run: 'scripts/fork-release-mac.sh "$KITSHN_SHA" "$KITSHN_TAG"',
    // The card "T3 Code signing keys". Agents need the owner to read it.
    secrets: ["51be6bb5-1683-42d4-b12b-fd067b7831ad"],
    // In this order. The apps look for nightly-mac.yml first, so it goes last. With files, kitshn
    // runs one build at a time for each tag, and a tag never cancels the build of another one.
    files: [
      "release-publish/*.dmg",
      "release-publish/*.zip",
      "release-publish/*.blockmap",
      "release-publish/nightly-mac.yml",
    ],
    timeout: "1h",
    fallback: "fork-release-mac.yml",
    // A push to the people who control the card. Without it, only the commit shows the failure.
    notify: "on-fail",
  });

// Fork: the Android APK mirror on apk.<zone> (scripts/apk-mirror/worker.js), public.
export default defineApp(
  cfApp({
    main: "scripts/apk-mirror/worker.js",
    compatibilityDate: "2026-10-01",
    env: { REPO: "Yarden-zamir/t3code" },
    hostname: "apk",
    subscriptions: {
      // Two subscriptions, because one pattern cannot match both kinds of tags.
      mac_app: macApp("v*-nightly.*0000"),
      mac_app_test: macApp("mac-test-*"),
    },
  }),
);
