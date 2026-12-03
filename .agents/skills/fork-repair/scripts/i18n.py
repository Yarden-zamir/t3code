# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Resolves merge conflicts in the GT translation catalogs, apps/*/src/i18n/translations/*.json.

Each catalog is one flat JSON object of message keys. Upstream and the fork both add keys, so
git conflicts on neighbour lines. This script takes the key union of both sides. A key that one
side removed stays removed. When both sides changed one value, upstream's value wins. Then it
formats and stages the files. Run `vp run i18n:check` after it: en.json must match the source.
"""

import json
import subprocess
import sys

import common

CATALOG_DIR = "/src/i18n/translations/"
type Catalog = dict[str, object]


def is_catalog(path: str) -> bool:
    return path.startswith("apps/") and CATALOG_DIR in path and path.endswith(".json")


def merge(base: Catalog, ours: Catalog, theirs: Catalog) -> tuple[Catalog, list[str]]:
    """The merged catalog in upstream's key order with fork-only keys at the end, and the keys
    that both sides changed to different values. Theirs is upstream in a merge of upstream main."""
    merged: Catalog = {}
    both_changed: list[str] = []
    for key in [*theirs, *(key for key in ours if key not in theirs)]:
        removed = key in base and (key not in ours or key not in theirs)
        if removed:
            continue
        if key not in theirs:
            merged[key] = ours[key]
        elif key not in ours or ours[key] == theirs[key] or ours[key] == base.get(key):
            merged[key] = theirs[key]
        elif theirs[key] == base.get(key):
            merged[key] = ours[key]
        else:
            merged[key] = theirs[key]
            both_changed.append(key)
    return merged, both_changed


def stage(path: str, number: int) -> Catalog:
    """A side of the conflict. A file that the merge base lacks has no stage 1."""
    if number == 1 and not common.git_ok("cat-file", "-e", f":1:{path}"):
        return {}
    catalog = json.loads(common.git("show", f":{number}:{path}"))
    if not isinstance(catalog, dict):
        common.fail(f"{path} stage {number} is not a JSON object.")
    return catalog


def main() -> None:
    root = common.repo_root()
    conflicts = common.git("diff", "--name-only", "--diff-filter=U", cwd=root).split()
    paths = [path for path in conflicts if is_catalog(path)]
    if not paths:
        print("No translation catalog has a conflict.")
        return
    for path in paths:
        merged, both_changed = merge(stage(path, 1), stage(path, 2), stage(path, 3))
        (root / path).write_text(json.dumps(merged, indent=2, ensure_ascii=False) + "\n")
        print(f"{path}: {len(merged)} keys")
        for key in both_changed:
            print(f"  both sides changed {key}, took upstream's value")
    result = subprocess.run([common.vp(root), "fmt", *paths], cwd=root, capture_output=True, text=True)
    if result.returncode != 0:
        common.fail(f"vp fmt failed:\n{result.stdout}{result.stderr}")
    common.git("add", "--", *paths, cwd=root)
    print(f"Merged and staged {len(paths)} catalogs. Run `vp run i18n:check` next.")


if __name__ == "__main__":
    sys.exit(main())
