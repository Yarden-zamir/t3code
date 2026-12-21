# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Resolves one conflict hunk of a file in a merge.

The hunks count from 1 in the order of the file. Hunk 1 is always the first one left, so after a
hunk is resolved, the next one is hunk 1 again. A side is the text between the markers; a diff3
base section (`|||||||`) is dropped.

Modes:
  ours          keep the fork side
  theirs        keep the upstream side
  ours+theirs   keep both, fork side first
  theirs+ours   keep both, upstream side first
  @<file>       replace the hunk with the text of <file>

It does not stage the file. Run `git add` once no hunk is left.
"""

import argparse
import sys
from pathlib import Path


def resolve(text: str, number: int, mode: str, replacement: str | None = None) -> str:
    lines = text.splitlines(keepends=True)
    out: list[str] = []
    index = 0
    seen = 0
    while index < len(lines):
        if not lines[index].startswith("<<<<<<< "):
            out.append(lines[index])
            index += 1
            continue
        seen += 1
        ours: list[str] = []
        theirs: list[str] = []
        cursor = index + 1
        while not lines[cursor].startswith(("=======", "||||||| ")):
            ours.append(lines[cursor])
            cursor += 1
        while not lines[cursor].startswith("======="):
            cursor += 1
        cursor += 1
        while not lines[cursor].startswith(">>>>>>> "):
            theirs.append(lines[cursor])
            cursor += 1
        if seen != number:
            out.extend(lines[index : cursor + 1])
        elif mode == "@":
            out.extend((replacement or "").splitlines(keepends=True))
        else:
            sides = {"ours": ours, "theirs": theirs}
            for name in mode.split("+"):
                out.extend(sides[name])
        index = cursor + 1
    if seen < number:
        raise ValueError(f"the file has {seen} conflict hunks, not {number}")
    return "".join(out)


MODES = ("ours", "theirs", "ours+theirs", "theirs+ours")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("file", type=Path)
    parser.add_argument("hunk", type=int, help="the hunk number, from 1")
    parser.add_argument("mode", help=f"{', '.join(MODES)} or @<file>")
    args = parser.parse_args()
    replacement = None
    mode = args.mode
    if mode.startswith("@"):
        replacement = Path(mode[1:]).read_text()
        mode = "@"
    elif mode not in MODES:
        parser.error(f"unknown mode {mode}")
    try:
        result = resolve(args.file.read_text(), args.hunk, mode, replacement)
    except ValueError as error:
        print(f"{args.file}: {error}", file=sys.stderr)
        return 1
    args.file.write_text(result)
    print(f"{args.file}: hunk {args.hunk} -> {args.mode if mode != '@' else 'replacement'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
