# Fork tools for agents

This guide maps owner tasks to the fork tools. It is for agents that operate the T3 machines of the owner through kitshn, and the fork deploys and updates. [fork/features.md](fork/features.md) explains each feature, and [fork/operations.md](fork/operations.md) holds the maintainer procedures. kitshn's SPEC.md holds the K-xxx requirements; MM-xxx numbers name older machine map rules that still hold.

Use the [delivery workflow](fork/WORKFLOW.md) for ownership, review and release.

## Rules

- Before a plan or status report, list recent merged fork PRs for that area. See [Change the fork](fork/operations.md#change-the-fork).
- Before you delegate with `isolation: worktree`, run `git fetch origin && git merge --ff-only origin/main` in your checkout. The child worktree starts from your local commit, not from `origin/main`.
- Prefer upstream code and generic solutions. Isolate fork code with one-line upstream hooks; see [Change the fork](fork/operations.md#change-the-fork).
- Never open or suggest PRs or issues on `pingdotgg/t3code`. Fork fixes stay in `Yarden-zamir/t3code`.
- Never kill a process that you found by a name, a path or a pattern. Kill only a PID that you started.
- Start and stop a worktree dev server with `node scripts/fork-dev-server.ts start` and `stop`, not with a bare `vp run dev`. A stop of the dev-runner PID alone leaves `node --watch` alive. See [Harmless verification](fork/operations.md#harmless-verification).
- Never write to `~/.t3/userdata` on a machine. It is the live install. Read it or copy from it only.
- Stage files by path only. Never use `git add -A` or `git add .`. Worktrees hold links to private files from `_shared/`.
- Before you open a pull request, review the change with the `review-loop` skill (`.agents/skills/review-loop`). Fill the "Review" section of the pull request template.
- If a change breaks an existing setup, mark it: put `!` after the type in the pull request title, for example `feat(machine-map)!: …`. Add a "## Breaking changes" section to the body, with one line per break: what changed, who is affected and what to do. The daily release puts these lines at the top of its notes.
- Before every push, run `vp run fork:check` and fix each failed step. On a branch with an upstream merge not yet in `origin/main`, it exits without checks; run `vp run check` and the fork tests instead, then wait for Fork CI. See [Check a change before you push](fork/operations.md#check-a-change-before-you-push).
- Add no new fork UI to `apps/mobile`: upstream replaces it with `apps/mobile-nitro`. Bug fixes, security and connection work go on. Ask the owner about anything else. For new fork UI, this rule replaces the client parity rule of `AGENTS.md`. Under "Surfaces" in the pull request, write "fork mobile freeze" on the `apps/mobile` line, and say on the Nitro line what ships there or that the fork leaves it out.
- Keep fork edits in an upstream file to 20 changed lines. An upstream file that already has more may only shrink. `vp run fork:check` fails otherwise. See [Edits in upstream files](fork/operations.md#edits-in-upstream-files).
- Put every fork behaviour behind a setting. A setting that only adds something without noticeable cost starts on. A setting that changes existing behavior or layout, installs or restarts anything, changes access or needs setup starts off.
- Set the values of the owner's machines through the kitshn settings state (`kitshn op t3.set_setting`), not through the code default.
- "Block background network contact" is on by default and holds kitshn back. To allow kitshn on a machine, call `t3_environment_preferences_update` there with `backgroundNetworkOverrides: {"kitshn": "allow"}`. The values are machine-local, so kitshn cannot set them.
- Enable requested features for the owner unless told otherwise. Report this; keep code defaults separate.
- Change shared server `threadCardLayouts` with "All environments" in T3 Settings, or for one machine with `kitshn op t3.set_setting`; backup: `_shared/thread-card-layouts.json`. Never use dotfiles settings pull scripts.
- Harmless screenshots, T3 browser previews, read-only checks and dev servers on copied data need no permission. See [Harmless verification](fork/operations.md#harmless-verification).
- Ask before live-state changes outside the request, publishing outside the fork, or deleting work. Never write live userdata directly.
- A broken Device panel, browser preview or MCP tool blocks work. Tell the owner first; see [Tool blockers](fork/operations.md#tool-blockers).
- Start no session-import threads, PRs or research until the owner raises session import again.
- Never deploy the VPS by hand. Merge to main. The automation deploys main.
- Never put secrets in the repository, a commit, a pull request or a comment. Secrets stay in `~/Github/t3code/_shared/`.
- Never add a model, harness or AI credit line to a commit, a pull request or a comment. This rule replaces the line in `AGENTS.md` that asks for one.

Mobile testers: read [Android emulator on the Mac](fork/operations.md#android-emulator-on-the-mac) before testing on the owner's Mac.

## Find the tools

- An agent in a T3 thread gets the fork MCP tools with the other T3 tools. Their descriptions hold the permissions, the side effects and the result shapes.
- In a terminal, run `t3 tool list` for all tools and `t3 tool describe <name>` before its first call. Run `t3 tool call <name> --input '<json>'` to call one. In a checkout, `node apps/server/src/bin.ts` replaces `t3`, but does not select the worktree dev server.
- Tool CLI commands, including `tool call`, target the live `~/.t3` server even from a worktree. Check `T3_ACP_*` and the CLI's "Pairing with ..." line before changes. To call a dev server from an agent shell, unset `T3_ACP_MCP_ENDPOINT` and `T3_ACP_MCP_AUTHORIZATION`, then pass `--base-dir`. The CLI refuses a `--base-dir` or `T3CODE_HOME` that does not match the shell's thread credential. Drive dev servers through their own UI or authenticated HTTP/WebSocket API; `pair` uses separate target discovery.
- Without a thread credential, the CLI forwards no tool to another machine (MM-1920).
- `kitshn run <machine> -- <command>` runs a command on another machine in a pipe, like ssh. See [Commands on other machines](fork/features.md#commands-on-other-machines).
- The fork MCP tools are `kitshn_publish` and `kitshn_address`. A thread sees them only while a kitshn daemon is registered on its server. Machine reads, commands, settings and joins are kitshn CLI commands. For other T3 tools on another machine, pass its `environmentId`; `t3_environment_links` lists them.
- To publish a file or a folder, call `kitshn_publish`; to give it an exact hostname, call `kitshn_address`. See [Publish to kitshn](fork/features.md#publish-to-kitshn). To call another kitshn op, run `kitshn op <op> '<json>'` in the agent shell. The shell holds `KITSHN_ATTEST_FILE`, so kitshn identifies the calling thread by `<placeId>/t3:thread-<threadId>`. Its display name is visible to anyone who can see that Member. A rename leaves grants unchanged. When kitshn makes an Ask, the CLI prints the `/ask/<id>` link and exits with code 3: tell the user, and after the approval run the same command again. See [kitshn provider](fork/features.md#kitshn-provider).
- Thread links in MCP results: a thread result carries `link` and `appLink`. For an MCP client outside T3 Code, `link` is the web address of the thread on the server that the client reached, `https://<server>/<environmentId>/<threadId>`. `appLink` is the `t3-thread://v2/<environmentId>/<threadId>` link that opens the desktop app and the fork Android app; a result that names a message, such as `t3_thread_send` or a message of `t3_thread_read`, adds `#<messageId>`. In T3 Code, `link` is a Markdown link to the same t3-thread address, labeled with the thread title when the server knows it. The fork never gives upstream's app.t3.codes link, because the fork Android app does not open it.
- Compatibility: `link` has the same address as on fork main before the upstream merge of 2026-11-04. `appLink` is new. No fork client ever received app.t3.codes links.
- A web page shows `appLink` to Android as an intent URL, `intent://v2/<environmentId>/<threadId>#Intent;scheme=t3-thread;package=com.yardenzamir.t3code;S.browser_fallback_url=<link>;end`, and the raw `appLink` elsewhere. The grocries site (`src/grocries/web/app.js` in Yarden-zamir/grocries) does this.

## Machines through kitshn

Each machine is one T3 server, for example Mac, VPS and Windows, and a provider on the kitshn map. kitshn is the only path between machines. The owner shares access on the kitshn map; agents do not change access.

- Run `kitshn state` first: it lists the machines and cards that this thread reaches. `kitshn status` shows this machine and its daemon.
- Cross-machine work uses kitshn links and the target's own T3 server, not SSH or a shared database. A machine whose T3 app card is shared with this machine is a linked environment: pass its `environmentId` to the T3 tools (K-1609). The T3 app level gives read-only, `auto` limited to the threads that this machine started there, or full access (MM-302). Each call carries the calling thread's limits (MM-1902). A target never lends its links onward (MM-1904).
- Links come only from kitshn. `t3 environment link` refuses, and Settings > Environments shows the links read-only. Ask the owner to share the cards on the kitshn map.
- `kitshn run <machine> -- <command>` runs a shell command on another machine, as the user of that machine's kitshn daemon; T3 there is not needed, so it also repairs a broken T3 (K-722). It needs the level control on the target for the calling thread (`<placeId>/t3:thread-<threadId>`, or the Member set `<placeId>/t3:agents`). When kitshn makes an Ask, the CLI prints the `/ask/<id>` link and exits with code 3: tell the user, and run the same command again after the approval. kitshn records each run and each forwarded call, without arguments or output (K-1610).
- To read a thread on another machine, call `t3_thread_read` with `threadId` and the `environmentId` of the thread (MM-1902, MM-1905).
- A kitshn pause empties the links and closes every grant. Only the owner resumes, on the kitshn map.
- Agents never join a machine and never change who may reach a machine.

| Task                                  | Do this                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See this machine on kitshn            | `kitshn state` and `kitshn status`.                                                                                                                                                                                                                                                                            |
| Give machine X access to machine Y    | Ask the owner to give X a grant on the T3 card of Y: view, use or control. For commands, the owner gives the thread the level control on Y.                                                                                                                                                                    |
| Read a thread on another machine      | `t3_thread_read` with `threadId` and `environmentId`. It needs a link from this machine to that machine.                                                                                                                                                                                                       |
| Run a tool on another machine         | The tool itself with `environmentId` from `t3_environment_links`.                                                                                                                                                                                                                                              |
| Run a command on another machine      | `kitshn run <machine> -- <command>`. `kitshn run --help` lists `--cwd`, `--detach` and the other flags.                                                                                                                                                                                                        |
| Start work on another machine         | `delegate_task` with `target.environmentId`, or `t3_thread_launch` with `environmentId`.                                                                                                                                                                                                                       |
| Change a setting on one machine       | `kitshn op t3.set_setting '{"cardId":"<T3 card>","scope":"server","key":"<key>","value":<value>}'`. No `value` clears the key. Machine-local keys are refused. The shared part is the owner's, in T3 Settings.                                                                                                 |
| Restart a server, collect diagnostics | `kitshn op t3.restart_server '{"cardId":"<T3 card>"}'`, or `t3.collect_diagnostics`. When kitshn makes an Ask, the CLI exits with code 3 and prints the link.                                                                                                                                                  |
| Check or clear stored history         | `kitshn op t3.storage_retention_status '{"cardId":"<T3 card>","mode":"clear-all"}'` shows the retention settings, the last run and a dry run. `t3.storage_retention_run` with `"mode"` and `"confirm": true` runs it; it needs the level control. See [History retention](fork/features.md#history-retention). |
| Stop the agents on one machine        | `kitshn op t3.stop_all_agents '{"cardId":"<T3 card>"}'`.                                                                                                                                                                                                                                                       |
| Pause scheduled tasks on one machine  | `kitshn op t3.pause_scheduled_tasks '{"cardId":"<T3 card>"}'`. `t3.resume_scheduled_tasks` restores tasks recorded as enabled when the pause began.                                                                                                                                                            |
| Stop everything                       | Ask the owner. Agents cannot pause kitshn.                                                                                                                                                                                                                                                                     |
| Join a new machine                    | The owner runs `kitshn join <code> --server <address>` on the machine.                                                                                                                                                                                                                                         |

## Terminal threads

A terminal thread is a thread whose view is a live shell. See [Terminal threads](fork/features.md#terminal-threads). The server setting `terminalThreads` must be on. Change it with `kitshn op t3.set_setting`. While it is on, the `terminal` entry of `orchestrator_capabilities` lists the shells as models and explains the use in `usage`.

| Task                               | Do this                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start a terminal thread            | `t3_thread_launch` with `modelSelection` `{"instanceId":"terminal","model":"terminal"}`. `message` is typed into the terminal. On another machine, pass its `environmentId`; the link to that machine must give full access (the level control on its T3 card), because a terminal thread runs only in full access mode. |
| Run a command in one and read it   | `t3_thread_send` to the thread, then `t3_thread_wait` and `t3_thread_read`. At a prompt of bash or zsh the answer holds the exit code and the output.                                                                                                                                                                    |
| Run one on a schedule or a webhook | `schedule_task` with the same `modelSelection`. Pass `bindToCurrentThread:false`. A webhook cannot use it: its values are typed into a shell, so the server refuses it.                                                                                                                                                  |

## Updates and deploys

| Task                             | Do this                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ship a fork change               | Open a pull request on `Yarden-zamir/t3code` and merge it to main after the checks pass. Main deploys itself.                                                                                                                                                                                                 |
| Update the Mac                   | Merge to main. Each code push publishes a desktop release, and the app downloads it. Use the desktop update button and choose **Install when idle** while work is running. Only managed servers advertise `t3.install_update`.                                                                                |
| Deploy a local build             | Run `scripts/fork-deploy-local.sh <ssh-host>` from the checkout. Use it only when the owner asks, because it restarts the server at once. See [Deploy a local build](fork/operations.md#deploy-a-local-build).                                                                                                |
| Update a headless server         | A server that runs as the background service installs updates itself when `forkUpdateMode` is `automatic`. To update it now, `kitshn op t3.install_update` with the T3 card id of that machine. See [Updates](fork/features.md#updates).                                                                      |
| Release a desktop app            | Merge to main. Each code push runs the workflow "Fork Release". It builds the Mac, Windows and Linux apps, the Linux server archives and `SHA256SUMS`. Then "Fork Android" adds the Android APK when the app changed.                                                                                         |
| Take upstream changes            | Run the task "Fork merge" now with `run_scheduled_task_now` on the Mac, or wait for its daily run at 03:00. See [Merge agent](#merge-agent). Never merge upstream by hand while a merge thread is active. Send your notes to that thread instead.                                                             |
| Build and install on the Mac     | Run `PATH="$PWD/node_modules/.bin:$PATH" ./scripts/fork-deploy-local.sh --mac --install` from `~/Github/t3code/main`. Use it only when the owner asks, because it replaces the running app.                                                                                                                   |
| Turn on native push on a machine | Ask the owner for the FCM service account file. Run `t3 native-push set-key < service-account.json` on that machine, or `kitshn run <machine> -- t3 native-push set-key < service-account.json` from another one. Remove it with `t3 native-push clear-key`. See [Native push](fork/features.md#native-push). |

## Merge agent

The T3 task "Fork merge" on the Mac, project "t3code fork", starts a run each day at 03:00 Israel time. Start it by hand for an urgent upstream fix. All runs use one long-lived thread, and each run starts a fresh session. The task prompt points here, so this section is the contract of the merge agent. The workflow side is in [Fork merge](fork/operations.md#fork-merge).

Start of a run:

0. Call `list_thread_pull_requests`. Every open pull request linked to the thread came from an earlier run of the same thread, also when the fresh session does not remember it. A `fork-sync/` branch is a sync in progress. A `fork-fix/` branch is a release or CI fix. Continue each one, keep it watched, and merge it under the rules below. Never unwatch or drop a linked open pull request. Escalate when you cannot finish it.
1. Fetch `origin main` and `upstream main`.
2. If fork main contains upstream main and `scripts/fork-adopted-upstream-prs.json` is empty, answer one line and stop. If the list has entries, `node scripts/fork-adopted-prs.ts sync` finds their new heads, so run steps 3 or 4. When the merge and the sync change nothing, remove the worktree, answer one line and stop. `node scripts/fork-adopted-prs.ts check` reads only local commits, so it does not find new heads.
3. If the pull request "chore(sync): merge pingdotgg/t3code main" is open, continue it. Do not open a second one. Merge `origin/main` into its branch, then `upstream/main`.
4. Otherwise, run `uv run .agents/skills/fork-repair/scripts/worktree.py create sync`. In that worktree, merge `upstream/main` with the commit subject `chore(sync): merge pingdotgg/t3code main`. `scripts/fork-release-notes.ts` reads this subject.

The merge:

- Resolve every conflict yourself. Keep the fork features and the upstream changes both working.
- Use the [fork-repair skill](../.agents/skills/fork-repair/SKILL.md) in this order: `shared_files.py`, `lockfile.py`, `route_tree.py`, `i18n.py`, then `node scripts/fork-adopted-prs.ts sync`, `checks.py` and `fork_tests.py`.
- Run `fork_tests.py` in chunks that each take less than 10 minutes.
- Fix the fork tests that upstream API changes broke.
- Keep upstream's `apps/server/src/provider/agentContextBudget.json` as the merge brings it. Update `agentContextBudget.fork.json` beside it as the skill says.

The pull request:

- Push the branch and open a draft pull request. Write a plain body: what upstream brought, each conflict and its resolution, and the fork fixes. Add the first line that `sync_cost.py` prints in the sync worktree. Under "Overlaps", name each new upstream feature that does the job of a fork feature, or write "none". Link the pull request to the thread, and watch it.
- Fix each check failure. Answer each bot thread. A test that fails in a CI shard is a code failure, also when it passes alone on the Mac. Reproduce it with the shard command that CI runs, then fix the cause at the lowest layer. No quarantine skip, no retry, no timeout change.
- Infrastructure failures only (a GitHub 504 on a release download, curl exit 22 on that download): rerun the failed jobs, at most three times. When only those jobs still fail and every code job is green on the head, merge, and name the skipped jobs and the reason in one line of the pull request body.
  - A codesign failure with "A timestamp was expected but was not found" is Apple's timestamp service, not our code. Rerun the failed job, at most three times, then escalate.
  - A `TestTimeoutError` in a browser test counts as infrastructure when the shard ran at least 2x slower than its usual time and every step of the failing test was slow. Rerun the job once, then treat a repeat as code.
- The label `agent-context-increase`: the check compares upstream and fork growth separately. When `agentContextBudget.fork.json` did not grow, add the label yourself and write the three deltas and "upstream text only" in the pull request body. When the check already ran red, remove and add the label again for a fresh run. When `agentContextBudget.fork.json` grew, escalate.
- Merge when Fork CI is green on the head and `origin/main` is an ancestor of the head. Run `gh pr ready`, then `gh pr merge --merge --admin --match-head-commit <head>`.
- After the merge, disable each active workflow that is not a `fork-*` workflow or `agent-context-budget.yml`. `checks.py` prints the commands. Run `node scripts/fork-build-cache-prune.ts --days 14`. Remove the worktree with `worktree.py remove`, unwatch the pull request, and send one line to the orchestrator thread that the task prompt names. Include the sync cost and the overlaps.
- After the merge, watch the Fork Release run on main once. On a download 504 or the codesign timestamp error above, rerun its failed jobs. On a code failure, run `worktree.py create fix <topic>`, fix it, open a draft pull request, link it and watch it. It is yours until it merges. Its body says "Review: none, merge agent rule", because the merge agent starts no second agent; the orchestrator arranges the review.
  - Check that the servers still update: about 15 minutes after `SHA256SUMS` is on the release, `t3_environment_read` of each idle server names the new version. An upstream check can refuse the update without a sign in the app. The reason is in `userdata/logs/boot-service.log` of that server. Put a server that stays behind in your line. A restart of the service needs the owner.
  - A macOS runner shortage is not a reason to rerun or to escalate. It shows as the job "Desktop macOS arm64" cancelled with "not acquired by Runner of type hosted". The workflow "Fork Release macOS catch-up" starts after each failed release run on main and reruns that job until it passes. Write "macOS starved, catch-up pending" in your line. A failed macOS build is a code failure.

Escalation:

- Escalate when you are stuck, when the worktree is in a messy state, or at an owner decision. Owner decisions include an adopted pull request that upstream closed, a fork feature that upstream replaced, a label, and a push that these rules forbid.
- To escalate, send one message to the orchestrator thread with `t3_thread_send`, mode `auto`. Start it with 🤖. Give the pull request link, the branch and the worktree, what you did, the exact error, and the question. Then end your turn. Leave the worktree as it is.
- A run ends in one of four states: nothing to do, merged, pull request open and watched, or escalated. A run never ends in silence.

Working rules:

- Start no subagents and no background runs.
- Never kill processes by a name or path pattern.
- Never write to `~/.t3/userdata`.
- Run tests with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1`, and without `T3_ACP_MCP_AUTHORIZATION`, `T3_ACP_MCP_ENDPOINT`, `KITSHN_ATTEST`, `KITSHN_ATTEST_FILE` and `T3_SERVICE_LAUNCHER_CONTEXT`.
- Do not run `vp run check:changed`. It takes more than 10 minutes on a merge.
- Run evals only when the merge changes fork model-facing text. Use `T3CODE_EVAL_ANTHROPIC_API_KEY` as [evals/README.md](../evals/README.md) says. Never set `ANTHROPIC_API_KEY`.

To pause the merge agent, call `schedule_task` on the Mac with the `scheduledTaskId` of "Fork merge" and `enabled: false`.

## Repair agent

When Fork CI or Fork Release fails on main, `scripts/fork-notify-agent.sh` posts the run to the webhook in the GitHub secret `T3_AGENT_WEBHOOK_URL`. The webhook is the scheduled task "Fork repair" on the VPS, in the project "t3code fork". It posts each run into one long-lived thread, "Fork repair", and the repair agent works there. As its last action, each run queues `/compact` into its own thread with `t3_thread_send` (mode `queue`). The compaction runs as its own turn after the run, so the next repair starts with compacted context. A turn cannot compact itself: the orchestrator rejects `/compact` as a steer.

- The repair agent watches the next run of the same workflow.
- The repair steps use the scripts of the [fork-repair skill](../.agents/skills/fork-repair/SKILL.md). An agent that repeats a manual step adds a script there, in the pull request it works on.
- The repair agent does not merge upstream. If a failure comes from an upstream change, send your notes to the [merge agent](#merge-agent) thread.
- On a retry, run the workflow with `notify_agent=false`, so that a second failure does not start another agent.
- A failure right after a failure of the same workflow does not post, when the notify job of the first failure succeeded and the first failure started less than 90 minutes before.
- To stop the repair agent, call `schedule_task` with the `environmentId` of the VPS, the `scheduledTaskId` of "Fork repair" and `enabled: false`. To stop all calls, delete the GitHub secret `T3_AGENT_WEBHOOK_URL`.
