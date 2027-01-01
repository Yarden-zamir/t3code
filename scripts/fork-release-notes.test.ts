import { assert, it } from "@effect/vitest";

import { classifyFirstParentCommit } from "./fork-release-notes.ts";

const subject = "chore(sync): merge pingdotgg/t3code main";

// fork-daily-release-data.test.ts covers the merge of an ordinary pull request.
it("lists upstream merges as such, from a pull request of the merge agent and made directly", () => {
  const parents = ["main-parent", "branch-parent"];
  assert.deepStrictEqual(
    classifyFirstParentCommit({
      parents,
      subject: "Merge pull request #488 from Yarden-zamir/fork-sync/2026-11-07-1720",
      body: `${subject}\n`,
    }),
    { _tag: "PullRequest", number: 488, title: subject, sync: true },
  );
  assert.deepStrictEqual(classifyFirstParentCommit({ parents, subject, body: "" }), {
    _tag: "UpstreamSync",
    upstreamHead: "branch-parent",
  });
});
