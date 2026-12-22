#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node script.
// Fork: fork edits in upstream files cause the conflicts of every upstream merge, so they may only
// shrink. A change fails when it leaves an upstream file with more than 20 fork-changed lines and
// more than the file had before. See docs/fork/operations.md "Edits in upstream files".
//
//   node scripts/fork-check-upstream-edits.ts
//   node scripts/fork-check-upstream-edits.ts --base <commit> --upstream-base <commit>
//
// It reads the working tree, so uncommitted changes count. Fork CI passes both commits, because its
// clone lacks the history to compute them.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";

const MAX_FORK_LINES = 20;
const EXCEPTIONS_PATH = "scripts/fork-upstream-edit-exceptions.json";

/** Files that a script or a fixed rule resolves in a merge, and the README, whose top is the fork's. */
const IGNORED = [
  /^pnpm-lock\.yaml$/,
  /^README\.md$/,
  /^apps\/web\/src\/routeTree\.gen\.ts$/,
  /^apps\/server\/src\/provider\/agentContextBudget\.json$/,
  /^apps\/[^/]+\/src\/i18n\/translations\/[^/]+\.json$/,
];

export interface UpstreamEditException {
  readonly path: string;
  /** The largest number of fork-changed lines that the file may have. */
  readonly lines: number;
  readonly reason: string;
}

/** Reads `git diff --numstat -z`. A binary file counts as no lines. */
export function parseNumstat(output: string): ReadonlyMap<string, number> {
  return new Map(
    output
      .split("\0")
      .filter((row) => row !== "")
      .map((row) => {
        const [added = "", deleted = "", ...path] = row.split("\t");
        return [path.join("\t"), (Number(added) || 0) + (Number(deleted) || 0)] as const;
      }),
  );
}

/** One line per upstream file whose fork edit grew past the limit. */
export function upstreamEditProblems(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  exceptions: ReadonlyArray<UpstreamEditException>,
): ReadonlyArray<string> {
  const allowed = new Map(exceptions.map((entry) => [entry.path, entry.lines]));
  return [...after].flatMap(([path, lines]) => {
    const previous = before.get(path) ?? 0;
    const limit = Math.max(MAX_FORK_LINES, previous, allowed.get(path) ?? 0);
    if (lines <= limit || IGNORED.some((pattern) => pattern.test(path))) return [];
    return [`${path}: ${previous} -> ${lines} fork-changed lines, the limit is ${limit}.`];
  });
}

function git(...args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function main(): void {
  const { values } = NodeUtil.parseArgs({
    options: { base: { type: "string" }, "upstream-base": { type: "string" } },
  });
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  const base = values.base ?? git("merge-base", "origin/main", "HEAD").trim();
  const upstreamBase = values["upstream-base"] ?? git("merge-base", "upstream/main", "HEAD").trim();
  const changed = git("diff", "--name-only", "--no-renames", "-z", base)
    .split("\0")
    .filter((path) => path !== "");
  if (changed.length === 0) {
    console.log("No changed files.");
    return;
  }
  // Only files that upstream has: a new fork file cannot conflict, but a deleted upstream file can.
  const forkEdits = (...head: ReadonlyArray<string>) =>
    parseNumstat(
      git(
        "--literal-pathspecs",
        "diff",
        "--numstat",
        "--no-renames",
        "--diff-filter=MD",
        "-z",
        upstreamBase,
        ...head,
        "--",
        ...changed,
      ),
    );
  const exceptions = JSON.parse(
    NodeFS.readFileSync(EXCEPTIONS_PATH, "utf8"),
  ) as ReadonlyArray<UpstreamEditException>;
  const problems = upstreamEditProblems(forkEdits(base), forkEdits(), exceptions);
  if (problems.length === 0) {
    console.log("No upstream file gained fork edits past the limit.");
    return;
  }
  for (const problem of problems) console.error(problem);
  console.error(
    `Move the code to a fork file and keep a one-line hook. See docs/fork/operations.md "Edits in upstream files" for exceptions.`,
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
