#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node script.
// Fork: the fork does no work in the old phone app, so apps/mobile stays equal to upstream at the
// upstream commit that this branch holds. See docs/fork/operations.md "The old phone app".
//
//   node scripts/fork-check-mobile-upstream.ts
//
// It reads the working tree, so uncommitted and untracked files count. While a merge is not
// committed yet, the upstream commits that it brings count too.

import * as NodeChildProcess from "node:child_process";

const FOLDER = "apps/mobile";

/** Files that may differ from upstream. Add one only if no change outside the folder helps. */
const EXCEPTIONS: ReadonlyArray<{ readonly path: string; readonly reason: string }> = [];

function git(cwd: string, ...args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const paths = (output: string) => output.split("\0").filter((path) => path !== "");

/** The newest upstream commit that the working tree holds, also through a merge in progress. */
export function upstreamBase(repoRoot: string): string {
  let merging: ReadonlyArray<string> = [];
  try {
    merging = [git(repoRoot, "rev-parse", "--verify", "-q", "MERGE_HEAD").trim()];
  } catch {
    // No merge runs.
  }
  // With several commits, git takes the base of upstream/main and a merge of all the others.
  return git(repoRoot, "merge-base", "upstream/main", "HEAD", ...merging).trim();
}

/** The files under apps/mobile that are not as the upstream commit has them. */
export function changedMobileFiles(
  repoRoot: string,
  base: string,
  exceptions: ReadonlyArray<{ readonly path: string }> = EXCEPTIONS,
): ReadonlyArray<string> {
  const allowed = new Set(exceptions.map((entry) => entry.path));
  return [
    ...paths(git(repoRoot, "diff", "--name-only", "--no-renames", "-z", base, "--", FOLDER)),
    ...paths(git(repoRoot, "ls-files", "--others", "--exclude-standard", "-z", "--", FOLDER)),
  ].filter((path) => !allowed.has(path));
}

function main(): void {
  const repoRoot = git(process.cwd(), "rev-parse", "--show-toplevel").trim();
  const base = upstreamBase(repoRoot);
  const changed = changedMobileFiles(repoRoot, base);
  if (changed.length === 0) {
    console.log(`${FOLDER} equals upstream at ${base.slice(0, 12)}.`);
    return;
  }
  for (const path of changed) console.error(`${path} differs from upstream.`);
  console.error(
    `The fork's phone app is apps/mobile-nitro. Restore the files with \`git checkout ${base.slice(0, 12)} -- <file>\`, and delete new ones. If these are translations, run \`vp run i18n:generate\` in apps/mobile-nitro instead. See docs/fork/operations.md "The old phone app" for exceptions.`,
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
