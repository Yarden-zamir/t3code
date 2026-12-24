// oxlint-disable effecttsgo/node-builtin-import -- plain Node test that runs a bash script against a fake gh.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

// Fork: scripts/fork-release-macos-catchup.sh reruns only the starved macOS job of the newest
// nightly and waits for it. A wrong rerun replaces a release run or reruns a real failure.
const script = NodePath.join(import.meta.dirname, "fork-release-macos-catchup.sh");
const MAC = "Desktop macOS arm64";
const KITSHN = "Mac app through kitshn";
const SHA = "a".repeat(40);

// Each gh call reads the next line of its file. The last line repeats.
const FAKE_GH = `#!/usr/bin/env bash
case "$1 $2" in
  "release list") kind=release-list ;;
  "release view") kind=release-view ;;
  "run list") if [[ " $* " == *" --commit "* ]]; then kind=run-list-commit; else kind=run-list; fi ;;
  "run view") kind=run-view ;;
  "run rerun") echo "$*" >>"$FAKE_GH_DIR/calls"; exit 0 ;;
  api*) kind=artifacts ;;
  *) echo "unexpected gh $*" >&2; exit 2 ;;
esac
n=$(cat "$FAKE_GH_DIR/$kind.n" 2>/dev/null || echo 0)
total=$(wc -l <"$FAKE_GH_DIR/$kind.jsonl")
echo $((n + 1)) >"$FAKE_GH_DIR/$kind.n"
sed -n "$((n < total ? n + 1 : total))p" "$FAKE_GH_DIR/$kind.jsonl"
`;

type Scenario = Partial<
  Record<
    "release-list" | "release-view" | "run-list" | "run-list-commit" | "run-view" | "artifacts",
    unknown[]
  >
>;

const releases = (...tags: string[]) => tags.map((tagName) => ({ tagName }));
const release = (withMac: boolean) => ({
  targetCommitish: SHA,
  assets: withMac ? [{ name: "nightly-mac.yml" }] : [{ name: "nightly-linux.yml" }],
});
const run = (
  attempt: number,
  mac: { status?: string; conclusion: string },
  others = "success",
) => ({
  attempt,
  // In the future, so the 7-day age limit never applies.
  createdAt: "2999-01-01T00:00:00Z",
  jobs: [
    {
      databaseId: 10 + attempt,
      name: MAC,
      status: mac.status ?? "completed",
      conclusion: mac.conclusion,
    },
    { databaseId: 1, name: "Desktop Linux x64", status: "completed", conclusion: others },
  ],
});

const baseScenario: Scenario = {
  "release-list": [releases("v1-nightly.2")],
  "release-view": [release(false)],
  "run-list": [[{ databaseId: 7, status: "completed" }]],
  "run-list-commit": [[{ databaseId: 7, conclusion: "failure" }]],
  artifacts: [{ artifacts: [{ name: "js-bundle", expired: false }] }],
};

const runScript = (scenario: Scenario) => {
  const bin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-catchup-"));
  NodeFS.writeFileSync(NodePath.join(bin, "gh"), FAKE_GH);
  NodeFS.chmodSync(NodePath.join(bin, "gh"), 0o755);
  for (const [kind, lines] of Object.entries({ ...baseScenario, ...scenario })) {
    NodeFS.writeFileSync(
      NodePath.join(bin, `${kind}.jsonl`),
      `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
    );
  }
  const result = NodeChildProcess.spawnSync("bash", [script], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_GH_DIR: bin,
      GH_REPO: "o/r",
      MAC_JOB: MAC,
      KITSHN_JOB: KITSHN,
      MAC_MANIFEST: "nightly-mac.yml",
      POLL_SECONDS: "0",
      BACKOFF_SECONDS: "0",
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  const calls = NodeFS.existsSync(NodePath.join(bin, "calls"))
    ? NodeFS.readFileSync(NodePath.join(bin, "calls"), "utf8").trim().split("\n")
    : [];
  return { status: result.status, output: result.stdout + result.stderr, calls };
};

describe("fork-release-macos-catchup.sh", () => {
  it("reruns the macOS job after each starved attempt until it passes", () => {
    const result = runScript({
      "release-view": [release(false), release(false), release(true)],
      "run-view": [
        run(1, { conclusion: "cancelled" }),
        run(1, { conclusion: "cancelled" }),
        run(2, { status: "queued", conclusion: "" }),
        run(2, { conclusion: "cancelled" }),
        run(2, { conclusion: "cancelled" }),
        run(3, { conclusion: "success" }),
      ],
    });
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(["run rerun --job 11", "run rerun --job 12"]);
    expect(result.output).toContain("has its macOS files");
  });

  it.each([
    ["the kitshn job when it ran, so a Mac that is back builds first", "success", 20],
    ["the macOS job when the kitshn job is off", "skipped", 11],
  ])("reruns %s", (_name, conclusion, jobId) => {
    const starved = run(1, { conclusion: "cancelled" });
    const kitshnJob = { databaseId: 20, name: KITSHN, status: "completed", conclusion };
    const result = runScript({
      "release-view": [release(false), release(true)],
      "run-view": [
        { ...starved, jobs: [kitshnJob, ...starved.jobs] },
        run(2, { conclusion: "success" }),
      ],
    });
    expect(result.calls).toEqual([`run rerun --job ${jobId}`]);
  });

  it("waits for a busy release run instead of a rerun", () => {
    const result = runScript({
      "run-list": [
        [{ databaseId: 8, status: "in_progress" }],
        [{ databaseId: 8, status: "completed" }],
      ],
      "release-list": [
        releases("v1-nightly.2"),
        releases("v1-nightly.2"),
        releases("v1-nightly.2"),
        releases("v1-nightly.3"),
      ],
      "run-view": [run(1, { conclusion: "cancelled" }), run(2, { conclusion: "cancelled" })],
    });
    expect(result.status).toBe(0);
    expect(result.calls).toEqual(["run rerun --job 11"]);
    expect(result.output).toContain("v1-nightly.3 replaces v1-nightly.2");
  });

  it.each([
    ["a failed macOS build", run(1, { conclusion: "failure" }), "not cancelled"],
    ["another failed job", run(1, { conclusion: "cancelled" }, "failure"), "other failed jobs"],
  ])("never reruns %s", (_name, view, message) => {
    const result = runScript({ "run-view": [view] });
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.output).toContain(message);
  });

  it("never reruns when the js-bundle artifact expired", () => {
    const result = runScript({
      "run-view": [run(1, { conclusion: "cancelled" })],
      artifacts: [{ artifacts: [{ name: "js-bundle", expired: true }] }],
    });
    expect(result.calls).toEqual([]);
    expect(result.output).toContain("js-bundle artifact is gone");
  });
});
