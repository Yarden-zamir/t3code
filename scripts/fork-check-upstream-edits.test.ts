import { assert, it } from "@effect/vitest";

import { parseNumstat, upstreamEditProblems } from "./fork-check-upstream-edits.ts";

const edits = (rows: Readonly<Record<string, number>>) => new Map(Object.entries(rows));

it("lets a small edit, an unchanged large edit and a shrinking edit pass", () => {
  const before = edits({ "a.ts": 5, "b.ts": 300, "c.ts": 300 });
  const after = edits({ "a.ts": 20, "b.ts": 300, "c.ts": 40 });
  assert.deepStrictEqual(upstreamEditProblems(before, after, []), []);
});

it("fails an edit that passes the limit and a large edit that grows", () => {
  const problems = upstreamEditProblems(
    edits({ "b.ts": 300 }),
    edits({ "a.ts": 21, "b.ts": 301 }),
    [],
  );
  assert.strictEqual(problems.length, 2);
  assert.include(problems[0], "a.ts: 0 -> 21");
  assert.include(problems[1], "b.ts: 300 -> 301");
});

it("an exception allows growth up to its own limit only", () => {
  const exception = { path: "a.ts", lines: 30, reason: "bug fix" };
  assert.deepStrictEqual(upstreamEditProblems(edits({}), edits({ "a.ts": 30 }), [exception]), []);
  assert.strictEqual(upstreamEditProblems(edits({}), edits({ "a.ts": 31 }), [exception]).length, 1);
});

it("ignores files that a merge script resolves", () => {
  const after = edits({ "pnpm-lock.yaml": 900, "apps/web/src/i18n/translations/de.json": 90 });
  assert.deepStrictEqual(upstreamEditProblems(edits({}), after, []), []);
});

it("reads added and deleted lines, and counts a binary file as none", () => {
  assert.deepStrictEqual(
    [...parseNumstat("3\t2\tapps/a file.ts\0-\t-\tassets/icon.png\0")],
    [
      ["apps/a file.ts", 5],
      ["assets/icon.png", 0],
    ],
  );
});
