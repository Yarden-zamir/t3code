# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Counts the conflicted files of upstream merges, the cost that the fork's edits in upstream files cause.

It replays each upstream merge with `git merge-tree`, so it changes no checkout. A generated file
has a script or a fixed rule that resolves it. Every other conflicted file counts as "by hand".
By default it prints the last upstream merge on HEAD, for the body of the sync pull request. With
--since, it prints one line per ISO week and the files that conflict most.
"""

import argparse
import collections
import concurrent.futures
import dataclasses
import datetime
import os
import subprocess
from pathlib import Path

import common
import i18n
import shared_files

GENERATED = {
    "pnpm-lock.yaml",
    "apps/web/src/routeTree.gen.ts",
    "apps/server/src/provider/agentContextBudget.json",
}


@dataclasses.dataclass(frozen=True)
class Sync:
    commit: str
    day: datetime.date
    upstream_commits: int
    by_hand: tuple[str, ...]
    generated: tuple[str, ...]


def is_generated(path: str) -> bool:
    return path in GENERATED or i18n.is_catalog(path)


def parse_conflicts(output: str) -> list[str]:
    """The paths of `git merge-tree --write-tree --name-only --no-messages -z`: the tree id, then one path each."""
    return [path for path in output.split("\0")[1:] if path]


def replay(root: Path, commit: str) -> Sync:
    result = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", f"{commit}^1", f"{commit}^2"],
        cwd=root,
        capture_output=True,
        text=True,
        check=False,
    )
    # 0 is a clean merge and 1 a conflicted one. Anything else is a failed replay, not a cheap sync.
    if result.returncode not in (0, 1):
        common.fail(f"git merge-tree {commit[:12]}: {result.stderr.strip()}")
    paths = parse_conflicts(result.stdout)
    return Sync(
        commit=commit,
        day=datetime.date.fromisoformat(common.git("log", "-1", "--format=%cs", commit, cwd=root)),
        upstream_commits=int(common.git("rev-list", "--count", f"{commit}^1..{commit}^2", cwd=root)),
        by_hand=tuple(path for path in paths if not is_generated(path)),
        generated=tuple(path for path in paths if is_generated(path)),
    )


def upstream_merges(root: Path, ref: str, upstream: str, since: str) -> list[str]:
    """The merges whose second parent is a commit of upstream main, oldest first."""
    in_upstream = set(common.git("rev-list", upstream, cwd=root).splitlines())
    merges = common.git("log", ref, "--merges", f"--since={since}", "--reverse", "--format=%H %P", cwd=root)
    rows = [line.split() for line in merges.splitlines()]
    return [row[0] for row in rows if row[0] not in in_upstream and row[2] in in_upstream]


def per_thousand(syncs: list[Sync]) -> str:
    commits = sum(sync.upstream_commits for sync in syncs)
    return f"{sum(len(sync.by_hand) for sync in syncs) * 1000 / commits:.0f}" if commits else "-"


def weekly(syncs: list[Sync]) -> list[str]:
    weeks: dict[str, list[Sync]] = collections.defaultdict(list)
    for sync in syncs:
        year, week, _ = sync.day.isocalendar()
        weeks[f"{year}-W{week:02}"].append(sync)
    lines = ["week      syncs  upstream commits  by hand  per 1,000 commits"]
    for week, items in [*sorted(weeks.items()), ("total", syncs)]:
        commits = sum(sync.upstream_commits for sync in items)
        by_hand = sum(len(sync.by_hand) for sync in items)
        lines.append(f"{week:<9} {len(items):>5} {commits:>17} {by_hand:>8} {per_thousand(items):>18}")
    return lines


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--ref", default="HEAD", help="branch that holds the merges (default HEAD)")
    parser.add_argument("--upstream", default="upstream/main", help="upstream side (default upstream/main)")
    parser.add_argument("--since", help="report every upstream merge since this date, for example 2026-12-01")
    args = parser.parse_args()
    root = common.repo_root()
    for ref in (args.upstream, args.ref):
        if not common.git_ok("rev-parse", "--verify", "-q", ref, cwd=root):
            common.fail(f"unknown ref {ref}. Run `git fetch origin` and `git fetch --no-tags upstream main`.")

    if args.since is None:
        sync = replay(root, shared_files.last_upstream_merge(root, args.ref, args.upstream))
        print(
            f"Sync cost of {sync.commit[:12]}: {len(sync.by_hand)} files by hand, "
            f"{len(sync.generated)} generated, {sync.upstream_commits} upstream commits."
        )
        for path in sync.by_hand:
            print(f"  {path}")
        return

    commits = upstream_merges(root, args.ref, args.upstream, args.since)
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        syncs = list(pool.map(lambda commit: replay(root, commit), commits))
    print("\n".join(weekly(syncs)))
    print("\nFiles by hand, most conflicts first:")
    for path, count in collections.Counter(path for sync in syncs for path in sync.by_hand).most_common(20):
        print(f"  {count:>4} {path}")


if __name__ == "__main__":
    main()
