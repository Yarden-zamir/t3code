import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { ack, cfApp, defineApp, subscribe, type EventEnvelope, type HandlerContext } from "kitshn";

/** The card that `github.link_repo` links to Yarden-zamir/t3code: the GitHub events of the repo are about it. */
const REPO_CARD = "app-t3code-1413269743-prod";

// Fork: the Android APK mirror on apk.<zone> (scripts/apk-mirror/worker.js), public.
export default defineApp(
  cfApp({
    main: "scripts/apk-mirror/worker.js",
    compatibilityDate: "2026-10-01",
    env: { REPO: "Yarden-zamir/t3code" },
    hostname: "apk",
    subscriptions: {
      // Fork: the macOS checks of a pull request of a trusted author (scripts/fork-ci-macos.sh) on a machine of the set
      // CI Macs, reported as the Check Run "CI Macs (macOS)". When no CI Mac is online, kitshn starts fork-ci-macos.yml
      // on a GitHub macOS runner instead. An untrusted pull request never reaches a Mac (trustedAuthorsOnly); Fork CI
      // checks it on Linux. See docs/fork/operations.md "CI Macs".
      macos: subscribe({
        on: "github.pr_synced",
        where: { subject: REPO_CARD },
        runOn: "CI Macs",
        concurrency: { mode: "cancel-previous", key: "pr" },
        timeout: "1h",
        run: (event, ctx) =>
          checkOnMac(event, ctx, {
            name: "CI Macs (macOS)",
            command: "bash scripts/fork-ci-macos.sh",
          }),
        fallback: {
          when: "all-offline",
          op: "github.dispatch",
          input: {
            cardId: REPO_CARD,
            workflow: "fork-ci-macos.yml",
            inputs: { pr: "{event.pr}", sha: "{event.headSha}" },
          },
        },
      }),
    },
  }),
);

// The helpers below are the same in the recipe of Yarden-zamir/kitshn. Limit: a copy in each repo; move them into the
// kitshn package when a third repo needs them.

/** The longest log tail that fits the 64 KB text of a Check Run, with room for its fence. */
const LOG_TAIL = 60_000;

/**
 * Runs `check.command` in the checkout of the pull request on this CI Mac and reports it on the commit as the Check Run
 * `check.name`, on the repo card that the event is about. It reports as the machine (`--as-machine`), which needs
 * `github.set_check_run` on that card. A failed check is a result, so the delivery acks; only a report that fails
 * throws, and kitshn runs the delivery again.
 */
async function checkOnMac(
  event: EventEnvelope<"github.pr_synced">,
  ctx: HandlerContext,
  check: { readonly name: string; readonly command: string },
) {
  const { headSha } = event.data;
  const started = await kitshnOp("github.set_check_run", {
    cardId: event.subject,
    name: check.name,
    headSha,
    status: "in_progress",
    title: `Running on ${hostname()}`,
  });
  const run = await runLogged(check.command, ctx);
  // Fenced or canceled, such as by a newer push to the pull request: that run reports instead.
  if (run === null) return;
  await kitshnOp("github.set_check_run", {
    cardId: event.subject,
    checkRunId: started.checkRunId,
    name: check.name,
    status: "completed",
    conclusion: run.code === 0 ? "success" : "failure",
    title: `${run.code === 0 ? "Passed" : `Failed (exit ${run.code})`} on ${hostname()}`,
    text: `\`\`\`\`text\n${run.log}\n\`\`\`\``,
  });
  return ack();
}

/**
 * Runs a command line in a login shell, so the tools of the Mac's user are on the PATH, and keeps
 * the tail of its output. It sends a heartbeat each 30 s; when kitshn answers `fenced` or `canceled`, it stops the
 * command and resolves with null.
 */
function runLogged(
  command: string,
  ctx: HandlerContext,
): Promise<{ code: number; log: string } | null> {
  return new Promise((resolve, reject) => {
    const shell = process.platform === "darwin" ? "/bin/zsh" : "bash";
    const child = spawn(shell, ["-lc", command], {
      env: { ...process.env, CI: "1" },
    });
    let log = "";
    const keep = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-LOG_TAIL);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let stopped = false;
    const beat = setInterval(() => {
      ctx.heartbeat().then((answer) => {
        if (answer === "ok") return;
        stopped = true;
        child.kill("SIGKILL");
      }, reject);
    }, 30_000);
    child.on("error", (error) => {
      clearInterval(beat);
      reject(error);
    });
    child.on("close", (code) => {
      clearInterval(beat);
      resolve(stopped ? null : { code: code ?? 1, log });
    });
  });
}

/** Calls one op as this machine with the kitshn binary that runs the callback, and resolves with its JSON answer. */
function kitshnOp(
  op: string,
  input: Record<string, unknown>,
): Promise<{ readonly checkRunId: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["op", "--as-machine", op, "--input", "-"]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(JSON.parse(out))
        : reject(new Error(`kitshn op ${op} failed (exit ${code}): ${err}`)),
    );
    child.stdin.end(JSON.stringify(input));
  });
}
