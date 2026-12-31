---
name: fork-repair
description: Scripts for the maintenance of the fork Yarden-zamir/t3code. Use to merge upstream main into the fork (the merge agent), to repair a failed Fork CI or Fork Release run, and for any repeated fork maintenance chore. Each step is one plain command, and agents keep the scripts current.
---

# Fork repair

These scripts do the repeated steps of two jobs. The merge agent merges upstream main into
fork main through a pull request. No workflow does this merge. A repair fixes a failed Fork CI or
Fork Release run on main. A failed run on main calls nobody. It shows only as a red check on
the commit and in the Actions tab of the repository. Each script is one command with no shell
substitution. It prints a short summary, writes long output to a log file, and prints the path
of that file. It exits with a non-zero code when its step fails.

Read [Merge agent](../../../docs/fork-agents.md#merge-agent),
[Repair a failed run](../../../docs/fork-agents.md#repair-a-failed-run) and
[Fork merge](../../../docs/fork/operations.md#fork-merge) for the rules. This skill does not
replace them.

## Scripts

Run each script from the root of the checkout that you repair. Run `<script> --help` for all
options.

| Command                                                                     | Use                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uv run .agents/skills/fork-repair/scripts/failed_run.py <run id or URL>`   | Print the failed jobs of a run and the output of each failed step.                                                                                                                                                                                                                                                                                                                                                         |
| `uv run .agents/skills/fork-repair/scripts/worktree.py create sync`         | Create the worktree `fork-sync-<UTC stamp>` on branch `fork-sync/<UTC stamp>` from `origin/main`, and install.                                                                                                                                                                                                                                                                                                             |
| `uv run .agents/skills/fork-repair/scripts/worktree.py create fix <topic>`  | Create the worktree `fork-fix-<UTC stamp>` on branch `fork-fix/<UTC stamp>-<topic>` from `origin/main`, and install.                                                                                                                                                                                                                                                                                                       |
| `uv run .agents/skills/fork-repair/scripts/worktree.py remove <folder>`     | Remove a repair worktree and its local branch. It prints the uncommitted files and unpushed commits that it discards.                                                                                                                                                                                                                                                                                                      |
| `uv run .agents/skills/fork-repair/scripts/lockfile.py`                     | In a merge with a `pnpm-lock.yaml` conflict: rebuild the upstream lockfile, and stage it when it holds no package version that neither side locked.                                                                                                                                                                                                                                                                        |
| `uv run .agents/skills/fork-repair/scripts/lockfile.py --rebuild`           | The same, when git merged `pnpm-lock.yaml` without a conflict but `vp i --frozen-lockfile` fails with `ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY`. After the merge commit, it uses the second parent of `HEAD` as the upstream side.                                                                                                                                                                                            |
| `uv run .agents/skills/fork-repair/scripts/resolve.py <file> <hunk> <mode>` | In a merge: resolve one conflict hunk of a file with `ours`, `theirs`, `ours+theirs`, `theirs+ours` or `@<file>` (replacement text). Hunks count from 1, and the next one left is hunk 1 again. It does not stage the file.                                                                                                                                                                                                |
| `uv run .agents/skills/fork-repair/scripts/route_tree.py`                   | In a merge that conflicts in `apps/web/src/routeTree.gen.ts` or moves route files: regenerate the route tree as the Vite router plugin does, and stage it.                                                                                                                                                                                                                                                                 |
| `uv run .agents/skills/fork-repair/scripts/i18n.py`                         | In a merge that conflicts in `apps/*/src/i18n/translations/*.json`: take the key union of both sides, keep keys that one side removed out, format and stage. Resolve a conflict in `vite.config.ts` first, because the formatter reads it. Then run `vp run i18n:check`. When it fails, run `vp run i18n:generate` in the app and `vp fmt` on the catalogs, then translate each key that has the English text in a locale. |
| `uv run .agents/skills/fork-repair/scripts/shared_files.py`                 | List the files that upstream and the fork both changed since the merge base, and write the upstream diff of each file to its own file.                                                                                                                                                                                                                                                                                     |
| `uv run .agents/skills/fork-repair/scripts/shared_files.py --last-merge`    | The same review for the last upstream merge on `origin/main`.                                                                                                                                                                                                                                                                                                                                                              |
| `uv run .agents/skills/fork-repair/scripts/sync_cost.py`                    | Count the conflicted files of the upstream merges that this branch adds to `origin/main`, by hand and generated. With `--since <date>`, print one line per week and the files that conflict most (about 30 s for 270 merges).                                                                                                                                                                                              |
| `uv run .agents/skills/fork-repair/scripts/fork_tests.py`                   | Run the fork tests in chunks of 20 (`--chunk <n>`). A chunk that runs out of memory (exit 137) runs again once in smaller chunks. Prints one re-run command.                                                                                                                                                                                                                                                               |
| `uv run .agents/skills/fork-repair/scripts/fork_tests.py --files <file>`    | Run the test files listed in a file, for example the `failed.txt` of an earlier run.                                                                                                                                                                                                                                                                                                                                       |
| `uv run .agents/skills/fork-repair/scripts/fork_tests.py --exclude <path>`  | Skip the test files under a path prefix. `--only <path>` keeps only those files. Both repeat, and both also apply to `--files`.                                                                                                                                                                                                                                                                                            |
| `uv run .agents/skills/fork-repair/scripts/checks.py`                       | Run the install, `vp run check` (format, lint and type errors of the whole workspace), the migration check, the adopted pull request check and `vp run i18n:check`. On a `fork-fix/` branch, then run `vp run fork:check`. On a `fork-sync/` branch, then run `vp run knip:check` and list the active upstream workflows with their `gh workflow disable` commands.                                                        |

- `worktree.py` reads the container (the folder that holds `.bare/`) from git, so it works on every machine.
- `fork_tests.py` selects the fork tests that [Fork merge](../../../docs/fork/operations.md#fork-merge) describes. It isolates
  Git configuration and removes the thread credentials, `GIT_TEMPLATE_DIR` and
  `T3_SERVICE_LAUNCHER_CONTEXT` from the test environment. It installs the Electron binary and
  Playwright Chromium when the selected tests need them.
- `--jobs <n>` runs n chunks at the same time, for a machine with spare cores and memory. Use it
  instead of starting the script several times: parallel first runs race on the Electron download.
- In a sync, also run `fork_tests.py --base origin/main`. It selects the tests that upstream
  changed, which the default selection leaves out. They can fail on a fork rule in the same file.
- On a small server, the `apps/server/` fork tests can stop the agent session. There, run
  `--exclude apps/server/` and leave those files to Fork CI. A foreground command also stops
  after 10 minutes. If a run takes longer, run `--only apps/web/` and `--exclude apps/web/`
  as two runs. If a run still stops, run it again with `--from-chunk <n>` at its first chunk
  without a result. Use the same filters and chunk size. The script rejects a resume point past
  the last chunk, including any explicit resume with an empty selection.
- `apps/mobile` is upstream's, unchanged, so a merge takes its files without a conflict. When
  `vp run i18n:check` fails for `apps/mobile`, run `vp run i18n:generate` in `apps/mobile-nitro`,
  which holds the fork's phone texts. See [The old phone app](../../../docs/fork/operations.md#the-old-phone-app).
- `shared_files.py` and `checks.py` need `upstream/main`. Run
  `git fetch --no-tags upstream main` first.
- The scripts call the existing `scripts/fork-*.ts` tools. They only run steps in order and
  report results.
- When an adopted pull request gets a new head, compare it with the listed one:
  `git range-diff <old base>..<old head> <new base>..<new head>`. A rebase head often carries
  only lint and API fixes. For an adopted file that the fork does not change, take the new
  head's version: keeping the fork side drops those fixes. Never take its migrations.
- A rebased head conflicts only because its base moved. Keep the fork side of each conflict
  (`git checkout --ours --pathspec-from-file=<list>`), then read `git diff --cached --stat HEAD`.
  It shows what the merge still adds:
  - a migration the fork left out: remove its file and its line in the migration test;
  - a hunk that repeats code fork main already has, such as a field or a test that the fork
    keeps in a `.fork.test.ts` file: restore that file with `git checkout HEAD -- <file>`;
  - the commits that changed in the range diff: apply them, for example with
    `git diff <old head> <new head> -- <files> > <patch>` and `git apply --3way --index <patch>`.

- `apps/server/src/provider/agentContextBudget.json` is upstream's budget, and the fork never
  edits it, so a merge takes upstream's version without a conflict.
  `agentContextBudget.fork.json` beside it holds what the fork tools and instructions add to each
  value. When the merge or a fork change moves the measured context, run
  `env -u T3_SERVICE_LAUNCHER_CONTEXT vp test run src/provider/AgentContextBudget.test.ts` in
  `apps/server` and write its "Received" values to `agentContextBudget.fork.json`.

## Keep this skill current

- When you do a repeated task by hand that no script covers, add a script or extend one for
  that real case.
- When a script is wrong, fix it. When a script is not used, remove it.
- Put the skill change in the pull request that you work on already, in the same commit
  series. Name each change in the pull request body under "Fork repair skill changes".
- Keep one row per command in the table above. This file is the index of the scripts.
- Keep changes generic. Do not add secrets, machine names, machine paths or a one-off fix for one run.
- Write each script as a uv script with PEP 723 metadata. Use the standard library. Add a
  dependency only when it removes much code, and check its latest version first.
- Read paths from git, not from fixed paths. A script must work on Linux and on macOS.
- Put pure logic in functions and test them in `scripts/test_scripts.py`. `vp run fork:check`
  runs these tests when a file of this skill changed.
- Never kill processes by a name or path pattern. Do not add command blocklists.

## Shell commands that pass Claude Code checks

Claude Code can ask for approval of a compound shell command, also in full access mode.
These rules keep each call plain:

- Run one command per call.
- Do not use `$(…)`, inline loops or `rm` inside a chain of commands. Use a script of this
  skill instead, or add one.
- Write a long list to a file, and pass the file to the next command.
- Run long commands in the foreground. A background command does not keep the thread awake.
