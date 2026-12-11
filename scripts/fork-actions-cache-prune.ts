#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- plain Node script.
// Fork: the fork's Actions caches pass the 10 GB repository limit, and GitHub then evicts the
// least recently used entries first, often the Gradle ones that Fork Android needs. Each main run
// saves new entries under a new content hash, so the older entries of the same prefix are dead.
// This script deletes them on main and keeps the newest entry per prefix and cache version.
//
//   node scripts/fork-actions-cache-prune.ts [--dry-run]
//
// It uses only Node built-ins and the gh CLI.

import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

const MAIN_REF = "refs/heads/main";
// Limit: gh lists at most this many entries. Raise it if main keeps more caches.
const LIST_LIMIT = 1000;

export interface CacheEntry {
  readonly id: number;
  readonly key: string;
  /** GitHub's hash of the cache paths, compression and OS. A key restores only for the same version. */
  readonly version: string;
  readonly createdAt: string;
}

/**
 * The prefix of a key is the key up to and including its last "-". Every fork and upstream cache
 * key ends with a content hash or a tool version after a "-", for example
 * `pnpm-full-v1-Linux-X64-<lockfile hash>` or `gradle-transforms-v1-<hash>`.
 * A key without "-" has no prefix and stays.
 */
export const keyPrefix = (key: string): string | undefined => {
  const end = key.lastIndexOf("-");
  return end > 0 ? key.slice(0, end + 1) : undefined;
};

/** The entries that a newer entry of the same prefix and version replaces. */
export const staleEntries = (entries: ReadonlyArray<CacheEntry>): CacheEntry[] => {
  const newest = new Map<string, CacheEntry>();
  const stale: CacheEntry[] = [];
  for (const entry of entries) {
    const prefix = keyPrefix(entry.key);
    if (prefix === undefined) continue;
    const group = `${entry.version} ${prefix}`;
    const kept = newest.get(group);
    if (kept === undefined) {
      newest.set(group, entry);
    } else if (Date.parse(entry.createdAt) > Date.parse(kept.createdAt)) {
      stale.push(kept);
      newest.set(group, entry);
    } else {
      stale.push(entry);
    }
  }
  return stale;
};

const gh = (args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("gh", args, { encoding: "utf8" });

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({ options: { "dry-run": { type: "boolean" } } });
  const entries: CacheEntry[] = JSON.parse(
    gh([
      "cache",
      "list",
      "--ref",
      MAIN_REF,
      "--limit",
      String(LIST_LIMIT),
      "--json",
      "id,key,version,createdAt",
    ]),
  );
  const stale = staleEntries(entries);
  console.log(
    `${entries.length} caches on ${MAIN_REF}, ${stale.length} replaced by a newer entry.`,
  );
  for (const entry of stale) {
    console.log(`${values["dry-run"] ? "would delete" : "delete"} ${entry.id} ${entry.key}`);
    if (!values["dry-run"]) gh(["cache", "delete", String(entry.id)]);
  }
}
