import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cfApp, defineApp, subscribe, term } from "kitshn";

// Enable only after the setup and isolation checks in docs/fork/operations.md.
const ENABLE_CI_MACS = false;
const REPO_CARD = "app-t3code-1413269743-prod";

const macos = subscribe({
  on: "github.pr_synced",
  where: { subject: REPO_CARD, match: { fork: false, trusted: true, baseRef: "main" } },
  runOn: "CI Macs",
  concurrency: { mode: "cancel-previous", key: "pr" },
  timeout: "1h",
  onLost: "retry-elsewhere",
  run: async (event, ctx) => {
    const { headSha } = event.data;
    // A failed report retries from the saved outcome, even if the first Mac is gone.
    let conclusion = ctx.checkpoint;
    if (conclusion !== "success" && conclusion !== "failure") {
      const { PATH, HOME, TMPDIR, USER, LOGNAME } = process.env;
      const child = spawn("bash", ["scripts/fork-ci-macos-checkout.sh", headSha], {
        env: { PATH, HOME, TMPDIR, USER, LOGNAME, CI: "1" },
        stdio: "ignore",
      });
      const [code] = await once(child, "close");
      conclusion = code === 0 ? "success" : "failure";
    }
    if ((await ctx.heartbeat(conclusion)) !== "ok") return;

    const cli = process.execPath.endsWith("/bun") ? "kitshn" : process.execPath;
    const result = spawnSync(cli, ["op", "--as-machine", "github.set_check_run", "--input", "-"], {
      input: JSON.stringify({
        cardId: event.subject,
        name: "CI Macs (macOS)",
        headSha,
        status: "completed",
        conclusion,
      }),
      stdio: ["pipe", "ignore", "ignore"],
    });
    if (result.status === 2 || result.status === 3) {
      return term("Check the installed Kitshn CLI and the machine grant for github.set_check_run.");
    }
    if (result.status !== 0) throw new Error("Mac check report failed");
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
