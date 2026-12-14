import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cfApp, defineApp, subscribe } from "kitshn";

// Enable only after the setup and isolation checks in docs/fork/operations.md.
const ENABLE_CI_MACS = false;
const REPO_CARD = "app-t3code-1413269743-prod";

const macos = subscribe({
  on: "github.pr_synced",
  where: { subject: REPO_CARD, match: { fork: false, trusted: true } },
  runOn: "CI Macs",
  concurrency: { mode: "cancel-previous", key: "pr" },
  timeout: "1h",
  run: async (event, ctx) => {
    const { headSha } = event.data;
    // The daemon owns the process group and stops it when the lease ends.
    const child = spawn("bash", ["scripts/fork-ci-macos-checkout.sh", headSha], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1" },
      stdio: "ignore",
    });
    const [code] = await once(child, "close");
    if ((await ctx.heartbeat()) !== "ok") return;

    // Publish only a final result. A report error asks kitshn to retry the delivery.
    execFileSync(process.execPath, ["op", "--as-machine", "github.set_check_run", "--input", "-"], {
      input: JSON.stringify({
        cardId: event.subject,
        name: "CI Macs (macOS)",
        headSha,
        status: "completed",
        conclusion: code === 0 ? "success" : "failure",
      }),
      stdio: ["pipe", "ignore", "ignore"],
    });
  },
  fallback: {
    when: "all-offline",
    op: "github.dispatch",
    input: {
      cardId: REPO_CARD,
      workflow: "fork-ci-macos.yml",
      inputs: { pr: "{event.pr}", sha: "{event.headSha}" },
    },
  },
});

// Fork: the Android APK mirror on apk.<zone> (scripts/apk-mirror/worker.js), public.
export default defineApp(
  cfApp({
    main: "scripts/apk-mirror/worker.js",
    compatibilityDate: "2026-10-01",
    env: { REPO: "Yarden-zamir/t3code" },
    hostname: "apk",
    ...(ENABLE_CI_MACS ? { subscriptions: { macos } } : {}),
  }),
);
