# Fork operations

Maintainer procedures of the fork [Yarden-zamir/t3code](https://github.com/Yarden-zamir/t3code): merges, releases, builds, installs, deploys and secrets.
User-facing fork features are in [features.md](features.md). Agents that operate the machines start with [fork-agents.md](../fork-agents.md).

## How the fork works

Fork main only moves forward. Nothing rebases or force-pushes it. To see all fork changes, run `git diff upstream/main...main`.

The fork disables every upstream workflow, because they need upstream's runners and secrets. Fork workflow files start with `fork-`. One exception stays on: `agent-context-budget.yml` runs on `pull_request`, so it gets no secrets and a read-only token, and fork PRs use its budget check. It checks growth in upstream's `agentContextBudget.json` and the fork's `agentContextBudget.fork.json` separately. The test checks their sum against the measured context.

### Fork merge

The T3 scheduled task "Fork merge" starts the merge agent each day. The agent merges `pingdotgg/t3code` main into fork main through a pull request. No workflow merges upstream. The agent rules are in [Merge agent](../fork-agents.md#merge-agent).

- The agent works in a `fork-sync/` worktree from `worktree.py create sync` of the [fork-repair skill](../../.agents/skills/fork-repair/SKILL.md). It merges upstream main, then the new heads of the [adopted upstream pull requests](#adopted-upstream-pull-requests), and resolves each conflict itself.
- It runs `checks.py` and `fork_tests.py` of the skill. `checks.py` runs `vp run check` (format, lint and type errors of the whole workspace), the migration check, the adopted pull request check and the i18n catalog check. Then it runs knip and lists the active upstream workflows.
- The fork tests are the test files that the fork changed since `git merge-base upstream/main HEAD`. A diff against a newer upstream main also lists files that only upstream changed.
- The apps/web fork tests run from `apps/web`, in its unit and browser projects. `fork_tests.py` installs Playwright Chromium for browser tests and server preview tests, and the Electron binary for desktop tests.
- To run the tests by hand, use `vp test run <files>`. Run apps/web tests from `apps/web` with `vp test run --project unit --project browser <files>`. Do not run the changed-file checks over all upstream changes. Wait for Fork CI on the pull request instead.
- The agent opens the pull request "chore(sync): merge pingdotgg/t3code main". The upstream merge commit on its branch has the same subject, and `scripts/fork-release-notes.ts` lists the upstream commits of that merge.
- The agent merges the pull request when Fork CI is green on its head and `origin/main` is an ancestor of the head. Main only moves forward.
- GitHub registers a new upstream workflow file only after main has it. So after the merge, the agent disables each active workflow except `fork-*` workflows and `agent-context-budget.yml`. Then it removes the worktree.
- The Upstream tab of the [changelog](features.md#changelog) shows the open pull request and its Fork CI state.
- To pause the merge agent, disable the task "Fork merge". Before you merge upstream by hand, read [Merge agent](../fork-agents.md#merge-agent).

### Migrations

Fork main registers only the migration ids and names that `upstream/main` has. The fork has no migrations of its own.

- The migrator skips every id up to the highest recorded id, whatever its name. So upstream's startup check (`checkMigrationHistory` in `apps/server/src/persistence/Migrations.ts`) refuses to start when the database recorded a migration of id 55 or higher under another name, or not at all. A fork-only id that upstream later gives to another migration thus stops every fork machine after the next upstream merge.
- Keep fork state outside the migration registry: in fork files, the secret store or existing tables.
- To adopt an open upstream pull request that adds a migration, remove its entries from `Migrations.ts` and its migration files in the adoption commit. Its code must then work without that schema.
- `scripts/fork-check-migrations.ts` enforces the rule. `vp run fork:check` and the Fork CI Lint job run it. It compares the registry of the working tree with `upstream/main`, and fails on each id that upstream main lacks or names differently.
- When upstream merges a migration, the upstream merge brings its file and registry entry like any other upstream change, at upstream's final number. A migration that the fork removed at adoption comes back this way. The fork never recorded the number of the open pull request, so a new number is no problem.

### Adopted upstream pull requests

Fork main holds open `pingdotgg/t3code` pull requests that upstream did not merge yet. [`scripts/fork-adopted-upstream-prs.json`](../../scripts/fork-adopted-upstream-prs.json) lists them in stack order. Each entry has the number, the title, the upstream branch (`headRef`), the head that fork main holds (`mergedHead`), the reason, and the optional `forkRules`. Today the list is empty.

After the upstream main merge, the merge agent runs `node scripts/fork-adopted-prs.ts sync`. For each entry, in list order, it reads the state of the pull request with `gh`:

- Open with the listed head: nothing changes.
- Open with a new head: it fetches `refs/pull/<number>/head` and merges it with a merge commit that also updates `mergedHead`. It never cherry-picks or rebases.
- Open, but the head is not on the `pingdotgg` branch `headRef`: the sync stops, because main deploys what the sync merges. Correct `headRef` if the list has it wrong. A pull request from another repository cannot be adopted: remove the entry.
- Merged into main: it drops the entry, because upstream main brings the final version. The run summary shows its fork rules as a warning, so that you undo the rules that upstream main now covers.
- Merged into the branch of another listed pull request: it drops the entry and appends its fork rules to that entry, which now carries its code.
- Merged into another branch: the sync stops. The owner decides whether the fork follows that branch.
- Closed without a merge: the sync stops. Fork main keeps the code. The owner decides whether the fork keeps it. To resume the sync, remove the entry, and revert its code if the fork does not keep it.

A stop in the sync is an owner decision, and the merge agent escalates it. A conflict is not: the agent resolves it. Then the migration check runs, because a new head can bring back a migration that the fork removed at adoption.

The script stops at the first conflict. Resolve that merge by hand with `git merge --no-ff <head>`, set `mergedHead` of the entry in the merge commit, and run the script again. `node scripts/fork-adopted-prs.ts check` checks the list: its schema and format, that HEAD holds each `mergedHead`, and that HEAD holds no upstream squash commit of a listed pull request. `vp run fork:check` and the Fork CI Lint job run it.

To adopt another open pull request, merge its head with `git merge --no-ff` on a new branch from `origin/main` and add its entry at its place in the stack order. Apply the [migration rule](#migrations).

The fork rules for upstream's linked environments, which upstream merged:

- The fork does not use upstream's manual links. `MachinePeers` gives `PeerLinks` and `PeerMcpClient` the kitshn links, and its `link` and `unlink` refuse.
- The fork hooks in upstream files: `MachinePeers.layer` in the runtime core of `server.ts`, and the refusal layer in `cli/environment.ts`.
- Links are always on. Only a managed policy with `linkedEnvironments: false` turns them off on a machine, the kitshn links too.

### Fork Release

`.github/workflows/fork-release.yml` builds the Windows and Linux apps and the server archives on each push to main and on manual dispatch. The [Mac app](#mac-app) of the release builds outside it.

- A push that changes only `docs` or `*.md` builds no release. The next release lists its commits. If one of the latest releases already has the commit, the run stops early.
- Only one release run works at a time, and a newer push never cancels it. A release is public as soon as its first platform is done, and another platform can still fail, so a release can lack files. GitHub keeps one waiting run, and a newer push replaces it. A burst of pushes thus builds only the running commit and the newest commit.
- `scripts/fork-release-notes.ts` writes the release notes from the first-parent commits on main after the previous release tag. Each line names its source, upstream or fork. The fork pull requests come last, because the update popover shows the last lines first and drops headings.
- The release builds Windows x64 (unsigned), and Linux x64 and arm64 AppImages (unsigned) in parallel, on GitHub-hosted runners. Each platform publishes when its build is done. The first one makes the release. GitHub makes the tag at the moment when the release becomes public, so the tag never exists without its release. The tag starts the build of the Mac app.
- The desktop jobs take the Rust helpers (resource monitor, Linux capture helpers) from the Actions cache while their crate sources stay the same. A new Rust version alone builds no new helpers. To force a build, delete the `resource-monitor-*` and `linux-capture-helpers-*` caches.
- Each Linux build also publishes the server archive `t3-<version>-linux-<arch>.tar.gz`. It holds the `t3` single executable, the web client and the native packages, so `t3 serve` runs without Node.
- When both Linux archives are on the release, the job "Server checksums" uploads `SHA256SUMS` last. It waits only for the Linux jobs, so servers can update before the Windows and Mac apps are there. The server updaters (`t3 update`, `t3 service install`, "Update everything") verify the archives against it. `t3 update` skips a release without `SHA256SUMS`. For "Update everything", each server installs the newest release that has it. If the offered release has no `SHA256SUMS` yet and no other newer release has it, that server's update fails with a checksum error, so try again after the upload.
- The release carries `nightly.yml` (Windows), `nightly-linux.yml` (x64) and `nightly-linux-arm64.yml` for electron-updater, and `nightly-mac.yml` as soon as the Mac app is there. Until a platform adds its file, its apps report no new update, also when an older release has a build that they lack. Each app checks again every hour. An update that it already found or downloaded stays. A release that never gets the file is repaired by the next one.
- A manual run from a branch other than main publishes no release. It uploads the files of each platform as workflow artifacts. It has its own concurrency group, so it never waits for or replaces a run of main.
- `CLI_RELEASE_REPOSITORY` in `packages/shared/src/cliRelease.ts` points the server updaters at the fork releases.

The builds use the `nightly` update channel, the app id `com.t3tools.t3code` and the data directory `~/.t3`. They replace the upstream Nightly app and keep its data.

### Daily release

Each day, the T3 scheduled task "Fork daily release" promotes a nightly to a release. It builds nothing.

- `node scripts/fork-daily-release-data.ts` picks the newest nightly on main after the previous release that has the Windows and Linux feeds, `SHA256SUMS` and the Mac app. If no such nightly has its Mac app, it picks the newest one without it, so a missing Mac app never stops the daily release. The Mac app can still join that release later: neither builder changes its text, its "latest" mark or its prerelease state. The script prints JSON with the changes since the previous release: fork changes, upstream changes and integration. If no new nightly exists, it prints `skip`.
- Integration is a merge that brings upstream commits: a sync pull request of the merge agent. Its fork commits are the conflict resolutions and fixes.
- Without a previous release, the range starts where the fork began, and the upstream group holds only the last upstream merge.
- An agent writes a notes plan from the JSON. The plan groups related changes into clusters, with a name and one sentence each, and orders clusters and changes by importance and cool factor. `--notes <plan.json>` prints the notes from it. The script fails and names each change that is missing, repeated or unknown.
- The notes start with the first clusters of each section, the highlights (5, unless the plan says otherwise). The full changelog lists every cluster on one line, with its changes in a collapsed block below it. Then the agent runs `gh release edit <tag> --prerelease=false --latest --title "T3 Code Fork <Israel date> v<version> (<first 12 characters of the commit>)" --notes-file <file>`. The tag and the assets stay.
- The title keeps the commit in brackets, because Fork Release and Fork Android Nitro find the release of a commit by its name.
- The title names the version, because the desktop updater shows the notes of a feed entry only when its title names the offered version.
- Each pull request item carries the images of its body, without badges and videos. A cluster in the plan can pick its images with `"images": [<url>, ...]`, from the images of any of its changes. The agent looks at each image and keeps only images that show what the line says. An empty list shows none. The script fails for a URL that no change of the cluster has. Without `images`, the notes show up to 4 images of the first change that has any, and each change's own images in the fold. The script reads the bodies with one GraphQL call per 100 pull requests, for the fork and for upstream.
- A change without a pull request body, such as a direct commit, gets its images from `docs/fork/release-images.json`. The file maps a ref (`#123` or the full commit) to a list of `{url, alt}`. The data script adds these images to the matching fork change. Add an image there through a pull request, so that it gets a review.
- A release body holds at most 125000 characters. Over the budget of 120000 characters, the full changelog leaves out the screenshots of its last clusters first. If that is not enough, the largest upstream clusters list fewer changes and link to the comparison between the two releases. The highlights, the breaking changes, the fork changes and all counts stay.
- A change is breaking when its pull request title has `!` after the type, its body has a "Breaking changes" section, it has the `breaking` label, or a commit has a `BREAKING CHANGE:` footer. Upstream changes count the same way. The JSON marks it `breaking: true`, with `breakingNote` from that section or footer.
- The plan gives each breaking change one line in `breaking`: `{section, change, line}`, with what changed, who is affected and what to do. The script fails when a breaking change has no line. The notes start with a "⚠️ Breaking changes" section, and a short warning sits right above "Full changelog", so the desktop update popover shows it first. The size budget never removes them.
- `--release <tag>` writes the data of a given release again, for example to rewrite its notes.
- The promoted release keeps its `-nightly.` tag. Nightly updaters go by that tag, so they get the next nightlies as before. Servers on the `daily` channel go by the prerelease flag, so they take only promoted releases.
- The desktop update popover shows the last 8 lines of the notes before "Full changelog". So the highlights come before that heading, and the full lists come after it. The popover leaves out `<details>` blocks.

### Fork CI

`.github/workflows/fork-ci.yml` runs the `ci.yml` commands on GitHub-hosted runners, for each push to main and each pull request to main. `ci.yml` needs upstream's Blacksmith runners, so it is disabled.

- A newer push to main or to a pull request cancels the Fork CI run of the older push.
- The job "Fork CI result" fails when any Fork CI job fails or is cancelled. Branch protection requires this one check.
- Fork CI compares a push with the commit of the last green push run, and a pull request with its base. Upstream's `.github/scripts/ci-changes.cjs` maps the changed files to packages and their dependents. A pull request runs only the jobs that those packages need. When only `docs/` or Markdown files changed, only the Lint job runs, on the changed files. A code push to main and a manual run run every job.
- Each job installs through upstream's `.github/actions/setup-ci-deps`. A cache hit makes no request to npm.
- The Lint job also runs `scripts/fork-check-doc-links.ts`. It fails on a relative link or an anchor that does not resolve in `README.md`, `docs/fork*` or `docs/fork/`.
- The Lint job also fetches upstream main and runs `scripts/fork-check-migrations.ts`. See [Migrations](#migrations).
- The Lint job also runs `scripts/fork-check-mobile-upstream.ts`. See [The old phone app](#the-old-phone-app).
- The Lint job also fetches the commits of HEAD without their files and runs `node scripts/fork-adopted-prs.ts check`. See [Adopted upstream pull requests](#adopted-upstream-pull-requests).
- A failed Fork CI or Fork Release run on main calls nobody. It shows only as a red check on the commit and in the Actions tab of the repository, so look there. To repair it, see [Repair a failed run](../fork-agents.md#repair-a-failed-run).
- Fork runs skip the upstream tests in `apps/server/src/fork/excludedUpstreamTests.ts` and `apps/web/src/forkExcludedUpstreamTests.ts`, each with its reason.

## Change the fork

Before a plan or status report, list recent merged fork PRs for the same topic:

```sh
gh pr list -R Yarden-zamir/t3code --state merged --search '<topic> sort:updated-desc'
git log origin/main -- <files>
```

Name the fork PRs that the plan builds on. Check fork merges first, then upstream.

- Prefer upstream scripts, CLI and docs. Explain why upstream alone does not meet the need.
- Keep fork changes generic. Add no special code paths for one machine or cloud provider.
- Put fork code in fork files: `forkSettings.ts`, `forkRpc.ts`, `fork/forkWs.ts`, `Fork*` components and `fork-*` scripts. Keep hooks in upstream files to one line. See [Edits in upstream files](#edits-in-upstream-files).
- The web thread card layout block in `Sidebar.tsx` is the known exception. Revisit it after upstream changes that block in two consecutive syncs. Also revisit it when upstream adds a card layout hook.
- If an open upstream PR covers the feature, keep the fork version until upstream merges it. Add a code comment naming that PR and the replacement trigger. Do not open an upstream PR or issue.
- Put every fork behavior behind a setting. A setting that only adds something without noticeable cost starts on. A setting that changes existing behavior or layout, installs or restarts anything, changes access or needs setup starts off.
- Put the schema field of a fork setting in `packages/contracts/src/forkSettings.ts`, not in the upstream `settings.ts`.
- Put a new fork setting in the upstream settings section where a user looks for it. Add its entry with a `place` to `FORK_SETTING_GROUPS` (`forkSettingsCatalog.ts`), its row in `FORK_SETTING_ROWS` (`ForkSettingsSlot.tsx`), and its search item with the `to` of that place (`forkSettingsSearch.ts`). Settings > Fork lists it from the catalog. For a new place, add it to `FORK_SETTING_PLACES` and put one `<ForkSettingsSlot place=... />` line in the upstream page. Add a fork preference to the reset list in `forkSettingsRestore.ts`.
- `forkSettingsRegistration.test.ts` fails when a fork setting has no Fork page row, no place outside the Fork page, no search result at its place, or no Restore defaults rule. It also fails when a place has no slot or two slots. A setting without a row needs a reason in that test.
- The top of `README.md`, up to the first `---` line, lists the fork features and fixes. Keep one line per feature, with a link to its section in [features.md](features.md). A pull request that adds, removes or changes a fork feature updates its line and its section.
- If an upstream merge conflicts in `README.md`, keep the fork section up to the first `---` line and take the upstream README below it.
- If an upstream merge conflicts on a tooltip line with a `ShortcutHint` (the key chips in upstream tooltips), take the upstream line, then add one `ShortcutHint` back. If the same file conflicts again, keep the upstream tooltip text in that file.
- A merge without conflicts can still break a fork feature. Each fork feature that changes upstream behavior needs a test of that behavior, so that the fork tests catch the break.
- Put fork tests in a fork test file next to the upstream test file: `foo.fork.test.ts` next to `foo.test.ts`, `Foo.fork.browser.test.tsx` next to `Foo.browser.test.tsx`. Do not add tests to an upstream test file. Change an upstream test only when a fork change breaks it, and keep that change small. Upstream changes its test files often, so fork tests in them cause sync conflicts.
- Server orchestration tests are Story tests: put a fork one in `apps/server/src/orchestration-v2/story/specs/<name>.fork.story.ts`. New tests use no mocks (`t3code/no-mock-soup-in-tests`). Fork suites that mocked before that rule are listed in `oxlint-plugin-t3code/fork-legacy-mock-soup-allowlist.json`; remove a file from that list when you move its suite off mocks.
- Prefer automated setup over manual instructions when the permission cost is acceptable. Keep documentation for steps that code cannot do.
- If setup lacks permission or an API refuses it, show the manual step, dashboard links and documentation links. Name the missing permission; never show the raw API error. Apply this rule to all fork automation.

### Harmless verification

Screenshots, T3 browser previews, read-only checks and worktree dev servers on copied data need no permission.
This fork rule overrides the `AGENTS.md` permission default for browsers and its ban on subagent dev servers.
Delegate slow verification to a low-cost subagent when suitable.
Still ask before live-state changes outside the request, publishing outside the fork, or deleting work.
Never write directly to live `~/.t3/userdata`.

Seed copied data with the dev server stopped:

```sh
vp run migrate-dev-db
```

Then start the worktree dev server. Use its own UI or API, not the live-server tool CLI.

```sh
node scripts/fork-dev-server.ts start              # add `-- --share` to share on the tailnet
node scripts/fork-dev-server.ts status
node scripts/fork-dev-server.ts stop
node scripts/fork-dev-server.ts orphans            # reports leftover dev processes, never kills
```

`start` runs `vp run dev` in a new process group, writes the log to `.t3/dev-server.log` and prints the ports and the `pairingUrl`.
`stop` stops the whole group, so that no `node --watch` process stays alive.
It refuses a group that does not run in this worktree.
`orphans` lists dev process groups with a deleted folder, or under PID 1 without a record.
It prints a `kill` command for each group. Only the owner runs it, after a check. Agents report the groups.
The helper works on macOS and Linux, not on Windows.

### Tool blockers

Check the intended tool first each session: Device panel, browser preview or MCP tool.
If it fails, tell the owner at once and before any workaround. Go on with the work that does not need the tool.
Start the reply with a red blocker line. State the cause and exact fix commands.
Ask: "Fix it now, or work around it?" Wait for the answer with the work that needs the tool; do not silently switch tools.

## Edits in upstream files

Fork edits in upstream files cause the conflicts of every upstream merge. New fork files almost never conflict. In the month before 2026-12-21, each 1,000 upstream commits brought 133 conflicted files that no script resolves. The goal is 80 or fewer.

- `scripts/fork-check-upstream-edits.ts` counts the added and deleted fork lines of each upstream file that a change touches. It fails when a file has more than 20 and more than before the change. `vp run fork:check` runs it, and the Fork CI Lint job on pull requests.
- To pass, move the code to a fork file and keep a one-line hook. You can also remove other fork lines from the same file.
- For an exception, add the path, the allowed lines and the reason to `scripts/fork-upstream-edit-exceptions.json`. A bug fix can add its own entry. For anything else, ask the owner first. Remove the entry when the file is below it again.
- The check ignores the README and the files that the fork-repair scripts resolve. It does not apply to a pull request that merges upstream.
- To measure the cost, run `uv run .agents/skills/fork-repair/scripts/sync_cost.py --since <date>`.

## The old phone app

The fork's phone app is T3 Nitro, `apps/mobile-nitro`. Since 2026-12-31, the fork does no work in the old app `apps/mobile` and publishes no APK of it. The folder stays, because Nitro uses upstream's icons, terminal files and translations from it.

- `apps/mobile` is byte for byte the folder of the upstream commit that main holds. An upstream merge takes it unchanged. If upstream's code there does not compile with a fork type, make the fork type accept it, for example with an optional field.
- `scripts/fork-check-mobile-upstream.ts` fails on any other content. `vp run fork:check` and the Fork CI Lint job run it. During a merge, also one of fork main into a branch that is behind, it compares with the newest upstream commit that the result holds. `EXCEPTIONS` in the script lists the files that may differ, each with a reason. Today the list is empty.
- Fork CI checks the types and the lint of the folder, but runs none of its tests, and `vp run fork:check` and `fork_tests.py` skip them too. `environment-maintenance.test.ts` there fails on the fork, because it names upstream's releases. `vp run check:changed` can still select it; ignore that one failure.
- **Translations:** the texts of fork code in Nitro and in the shared packages are in `apps/mobile-nitro/src/i18n/forkTranslations`. They hold only what upstream's catalogs lack. Run `vp run i18n:generate` in `apps/mobile-nitro`, not in `apps/mobile`, then translate the new keys. `vp run i18n:check` checks both. When upstream adds a language, `messages.fork.test.ts` in Nitro fails until `forkCatalogs.ts` loads it.
- **Old code:** the last commit with the fork's work is `2dc430984e6`. Read a file with `git show 2dc430984e6:apps/mobile/<path>`. Port the behavior to Nitro, not the React Native UI.

## Check a change before you push

Run this command before every push:

```sh
vp run fork:check
```

- It runs the quick Fork CI checks on the files that changed since the merge base with `origin/main`. Uncommitted and untracked files count.
- On a branch with a merge whose second parent is not in `origin/main`, it prints one line and exits 0 without checks. This keeps sync repairs from checking every upstream change locally. Run `vp run check` and the fork tests described in [Fork merge](#fork-merge), then wait for Fork CI on the pull request.
- The steps are `vp run check` (format, lint and type errors of the whole workspace), knip, the tests of the changed files, the doc link check, the migration check, the check of [fork edits in upstream files](#edits-in-upstream-files), the check that [`apps/mobile` equals upstream](#the-old-phone-app), the check of the adopted upstream pull requests, and the Python tests of the fork-repair skill when its scripts changed. The migration check reads the local `upstream/main`, so run `git fetch upstream main` first. The tests are the changed test files, the tests next to changed source files, `forkSettingsRegistration.test.ts` and the React Compiler coverage test of a changed web app.
- It prints one line per step: pass, fail or skipped with the reason. It exits with an error when a step fails.
- Without Playwright Chromium, it skips the browser tests and prints the install command.
- Fork CI still runs the full test suites, the desktop build and the Rust crates.
- Keep `fork:check` fast. Time each proposed step before adding it; never add a slow step.
- A few seconds is acceptable; tens of seconds is not. Weigh value against time without asking the owner.
- Report the decision and measured time. Leave slow checks to CI.

## Versions

The version is `<upstream base version>-nightly.<UTC date>.<build number>`.

- The build number is one integer, because the build and the app read the update channel from `-nightly.<date>.<number>`.
- CI uses the workflow run number times 10000, for example `0.0.46-nightly.20261011.180000`.
- A local build adds the minute of the UTC day (1 to 1440) to the newest CI number, for example `0.0.46-nightly.20261011.180845`. A local build is thus newer than the CI release it follows, and older than the next CI release.

## App icon

The fork replaces the nightly icons with the Tick3d lightning icon from `assets/fork/tick3d-macos.svg`. The desktop app, its notifications, the bundled web page and the installed web app use these files. iOS and the maskable web icon need a tile without transparent corners, so they come from `assets/fork/tick3d-full-bleed.svg`. A release and a local server build copy the nightly web files into the built client, `apps/server/dist/client`. `apps/web/public` keeps the development icons, and development and production builds keep their own regular icons. Three files in `apps/web/public` always show the fork icon, in every build: `icon-maskable-512.png`, and `icon-192.png` and `icon-512.png`, which only an installed app from an older build still asks for. The Nitro APK draws the icon as vector drawables, `fork_ic_launcher_*.xml` in `apps/mobile-nitro/android/app/src/fork/res/drawable/`, after `assets/fork/tick3d-android-foreground.svg`. To change the icon, edit the SVG and run:

```sh
S=assets/fork/tick3d-macos.svg N=assets/nightly T=$(mktemp -d)
rsvg-convert -w 1024 -h 1024 $S -o $N/nightly-macos-1024.png && cp $N/nightly-macos-1024.png $N/nightly-universal-1024.png
rsvg-convert -w 180 -h 180 $S -o $N/nightly-web-apple-touch-180.png
for s in 192 512; do rsvg-convert -w $s -h $s $S -o $N/nightly-web-icon-${s}x${s}.png && cp $N/nightly-web-icon-${s}x${s}.png apps/web/public/icon-$s.png; done
for s in 16 32; do rsvg-convert -w $s -h $s $S -o $N/nightly-web-favicon-${s}x${s}.png; done
for s in 16 24 32 48 64 128 256; do rsvg-convert -w $s -h $s $S -o $T/$s.png; done
magick $T/{16,24,32,48,64,128,256}.png $N/nightly-windows.ico && cp $N/nightly-windows.ico $N/nightly-web-favicon.ico
F=assets/fork/tick3d-full-bleed.svg
rsvg-convert -w 1024 -h 1024 $F -o $T/ios.png && magick $T/ios.png -alpha off $N/nightly-ios-1024.png
rsvg-convert -w 512 -h 512 $F -o $T/maskable.png && magick $T/maskable.png -alpha off apps/web/public/icon-maskable-512.png
```

## Mac app

The owner's Macs build the signed Mac app of each release through kitshn. GitHub builds it when none of them can. GitHub sometimes has no free macOS runner for hours, so it is only the fallback.

1. The tag of a release starts the subscription `mac_app` in `kitshn.recipe.ts`. It takes the tags of [Fork Release](#fork-release), whose number ends with `0000`. It never takes the tag of a [local build](#versions).
2. kitshn starts `scripts/fork-release-mac.sh` on a Mac that is online, in a clean checkout of the commit. It gives the script the signing keys from the card "T3 Code signing keys".
3. After the build passed, kitshn adds the files to the release, `nightly-mac.yml` last. The commit gets the check `kitshn / mac_app` with a link to the log.
4. The script ends with 75 on a Mac on battery, without Apple silicon, without the macOS 26 SDK or without trust in the certificate, and also when the build fails, because a Mac can fail for reasons of its own. Then the next Mac gets the build. After the last one, or when no Mac is online, kitshn starts `.github/workflows/fork-release-mac.yml`, which runs the same script on a GitHub runner.
5. When the GitHub build fails too, the check on the commit turns red. The same happens when a build takes longer than an hour or when an upload fails. The people who control the app card then get a push from kitshn (`notify` in the recipe).

Rules:

- **One builder for each release.** Two builds of one version have the same file names with other contents, so a mix gives an update that the apps refuse. kitshn gives a run to one Mac at a time, and starts the workflow only after the last Mac gave the build back. To build again, use **Run again** in the Events section of the app card or **Re-run** on the check. Do not start the workflow by hand while kitshn builds. When the release has `nightly-mac.yml`, both ways build nothing: the workflow ends green with a notice, and the run in kitshn ends as failed with that reason. An upload that stopped before `nightly-mac.yml` can be built again.
- **Only commits of main.** Whoever can push a tag can start a build with the certificate. So kitshn gives keys only to a commit on the default branch and refuses any other one before the checkout. The workflow runs only from main and makes the same check. The command comes from the last deploy of the recipe, and the script from the commit.
- A newer release does not stop the build of an older one. A newer run of the same tag does.
- A Mac needs the certificate as a trusted root: run the `security add-trusted-cert` command [below](#trust-the-certificate-on-your-mac) once. The import is not needed.
- This build has no T3 Connect config, also when the variables in [Secrets and variables](#secrets-and-variables) are set.

For a test, push the tag `mac-test-<number>` on a commit of main. The subscription `mac_app_test` builds it the same way, with the version `0.0.0-nightly.20200101.<number>`, so no app updates to it. With the tag `mac-test-<number>-github`, every Mac refuses the build, which proves the way to GitHub. Delete the release and the tag afterwards, because the fork changelog lists every release.

## macOS signing

The fork signs with the self-made certificate "Yarden Zamir T3 Fork". The fork does not notarize. Squirrel.Mac installs an update only when the update has the same signature as the running app, so every build must use the same certificate.

- The certificate, the key and the `.p12` password are in `_shared/signing/` in the repository container. They are not in git.
- The repository secrets `CSC_LINK` (base64 `.p12`) and `CSC_KEY_PASSWORD` hold the same certificate.
- `T3CODE_DESKTOP_MAC_SELF_SIGNED=true` tells `scripts/build-desktop-artifact.ts` to skip the passkey entitlements. Passkeys need an Apple team.
- The first install over an upstream Nightly app is manual (`scripts/fork-install/install.sh --force`), because that app has another signature. macOS can block the first start of an app that is not notarized. Try to open it once, then select Open Anyway in System Settings > Privacy & Security.

### Trust the certificate on your Mac

Do this one time before the first local build:

```sh
security import _shared/signing/cert.p12 -k ~/Library/Keychains/login.keychain-db -T /usr/bin/codesign -P "$(cat _shared/signing/p12-password.txt)"
security add-trusted-cert -r trustRoot -p codeSign -k ~/Library/Keychains/login.keychain-db _shared/signing/cert.pem
security find-identity -v -p codesigning
```

The last command must list "Yarden Zamir T3 Fork".

## Update and install

The desktop app and the server follow one update policy, see [Updates](features.md#updates). Each OS family has one install script, and one script deploys a local build. Only the last step differs between the two programs.

| Step                     | Desktop app                                                         | Server (`t3 service install`, Linux)                                                 |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| First install            | `scripts/fork-install/install.sh` or `install.ps1`                  | `scripts/fork-install/install.sh` on Linux without a display                         |
| Newest release and check | electron-updater, against the `nightly*.yml` feed of the release    | the newest release with `SHA256SUMS`, against `SHA256SUMS`                           |
| Download by itself       | the main process, with each hourly check (`forkUpdatePolling.ts`)   | with the install                                                                     |
| When idle                | the window asks `mayInstall` of its server right before the install | `ForkUpdates` checks every 5 minutes                                                 |
| Last step                | electron-updater quits the app and installs the new one             | the service launcher starts the new runtime on trial, then the `t3` launchers follow |
| Local build              | `scripts/fork-deploy-local.sh --mac`                                | `scripts/fork-deploy-local.sh <ssh-host>`                                            |

- Keep a release on each code push to main; never slow the update path. See [Fork Release](#fork-release) for the docs-only exception.
- Ask the owner before you move a server to another install path. Routine version-directory updates are not install-path migrations.
- The server install is the upstream self-update. It unpacks the release into `<T3 home>/runtime/versions/<version>`, and the service launcher starts it on trial. If the new version does not start, the launcher goes back to the old version. A version that rolled back or failed is not tried again. A newer release is tried.
- When the new server is ready, it points each `t3` launcher of its T3 home at its runtime: the ones that the file `<T3 home>/runtime/launchers` lists, and `~/.local/bin/t3` (`T3CODE_INSTALL_BIN_DIR`). Only a link into `runtime/versions` changes (`apps/server/src/fork/forkLaunchers.ts`).
- On a managed server, the kitshn op `t3.install_update` waits for idle even with `forkUpdateMode` set to `manual`. The server selects the highest eligible version on the first page of releases. GitHub can put a promoted daily first. On desktop, choose **Install when idle** in the app.
- The update channel of the server, set with the kitshn op `t3.set_update_channel` of the T3 card, picks its feed: `nightly` (default) takes each nightly, `daily` takes only the releases that [Daily release](#daily-release) promoted. A server never installs an older build when the feed changes.
- A restart stops the running turns. "Continue threads after restarts" (`continueThreadsAfterServerUpdate`) and [Recover interrupted agents](features.md#recover-interrupted-agents) continue them.
- "Update everything" and `t3 update` also install fork releases. A self-update request for a version without a fork release installs the newest fork release instead. The Play Store app checks upstream releases, so its "Check for updates" installs the newest fork release.

### Install the fork

`scripts/fork-install/` installs the fork on a new machine. Then join the machine to kitshn: `kitshn join <code> --server <address>`. "Add machine" on the kitshn map gives the code.

```sh
curl -fsSL https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.sh | bash
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.ps1)))
```

- On macOS, `install.sh` downloads the newest nightly `.dmg`, copies the app to `/Applications` and opens it.
- On Windows, `install.ps1` downloads and runs the newest nightly `.exe`. The NSIS installer replaces an installed app.
- On Linux with a display (`DISPLAY` or `WAYLAND_DISPLAY`), `install.sh` downloads the newest nightly AppImage to `~/Applications/T3-Code.AppImage`, adds a menu entry and starts it. AppImages need FUSE 2, for example `sudo apt install libfuse2t64`.
- The macOS and Linux desktop installs keep an installed app, because the app updates itself. `--force` replaces it.
- On Linux without a display, `install.sh` runs `scripts/install.sh`, the upstream installer pointed at the fork releases. It unpacks the newest release into `~/.t3/runtime/versions/<version>`, checks it against `SHA256SUMS` and links `~/.local/bin/t3` to it. Then it runs `t3 service install`. The machine needs no Node.
- The drop-in file `~/.config/systemd/user/t3code.service.d/fork.conf` keeps the headless server on `127.0.0.1:3773` with the PATH of the installer shell.
- `t3 service install` turns on lingering, so the server keeps running after logout. If that needs an administrator, it says so. See [background-service.md](../user/background-service.md#troubleshooting).
- The installers read the release list of the GitHub API, because the nightlies are prereleases and `releases/latest` skips them.
- Run `install.sh --help` for the options.

### Deploy a local build

A local build is the fast way to try a change before a release. It does not replace the normal flow: merge the change to main, and its CI release reaches every machine. The version follows [Versions](#versions), so the next CI release replaces a local build.

| Command                                         | Result                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `scripts/fork-deploy-local.sh <ssh-host>`       | Builds the server, installs it on the headless Linux server and switches its service. The server must run as the service. |
| `scripts/fork-deploy-local.sh --archive <arch>` | Builds only the server archive for `linux-x64` or `linux-arm64` into `release/`.                                          |
| `scripts/fork-deploy-local.sh --mac`            | Writes the signed ZIP and `nightly-mac.yml` to `release/`. It skips the DMG, which only a first manual install uses.      |
| `scripts/fork-deploy-local.sh --mac --install`  | Quits T3, keeps the previous app in `_shared/backup/`, installs the new build and starts it.                              |
| `scripts/fork-deploy-local.sh --mac --publish`  | Push the commit first. Creates a prerelease on the fork. Installed fork apps offer it as an update.                       |

- The CI number of the version is the highest build number of the fork releases, not the first release in the list. The daily release moves to the top of the list.
- Server: the script reads the system of the server with `ssh <ssh-host> uname -sm`. It supports Linux x64 and arm64.
- Server: it builds the web client and the `t3` executable here. It takes the native packages and the resource monitor from the newest fork release that has `SHA256SUMS`.
- Server: if the checkout changes `apps/server/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` or `patches` since that release, the script stops. Such a change needs a release.
- Server: the script unpacks the build into `<T3 home>/runtime/versions/<version>` and runs `t3 update <version> --yes`. The service restarts at once, and the restart stops running agent turns.
- Server: after the switch, the script waits up to 90 seconds until `/.well-known/t3/environment` of the server reports the new version. If it does not, the script runs `t3 update <previous version> --yes --allow-downgrade` on the server and fails. If that rollback fails, it prints the command to run on the server. The earlier version is still in `runtime/versions`.
- Server: `<T3 home>` is `~/.t3` of the SSH user, or `T3CODE_HOME` of the SSH session. Connect as the user that runs the service.

### Set up a headless Linux machine

These steps set up a Linux server without a display, for example Ubuntu 24.04 on arm64. Run them over SSH as the normal user. Do not run the installer with `sudo` or `su`, because the server runs as a systemd user service.

1. On the machine, install the fork:

   ```sh
   sudo apt-get update && sudo apt-get install -y curl tar ca-certificates libatomic1
   curl -fsSL https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.sh | bash
   ```

2. Install kitshn 3 and join the machine with `kitshn join <code> --server <address>`. "Add machine" on kitshn gives the code. Run the T3 server as the OS user of the kitshn daemon, because `plugins.sock` has mode 0600. When the daemon runs as another OS user, set `KITSHN_PLUGINS_SOCKET_GROUP` on the daemon to a group of the T3 user, and set `KITSHN_PLUGINS_SOCKET` for both to the same path, for example `/run/kitshn/plugins.sock`. The socket needs a folder of its own that the daemon's user owns and the group can enter (mode 0750). kitshn refuses its data folder for a group.
3. For guest links, [give the server its public address](#give-the-server-its-public-address).

- The tunnel connects outbound, and the server listens only on `127.0.0.1`, so the cloud firewall needs no change. Keep the default firewall rules of the cloud and its image.
- To check the server, run `t3 service status` and `systemctl --user status t3code.service`.
- To update the server by hand, run `t3 update`. See [Update and install](#update-and-install).

### Give the server its public address

kitshn makes the tunnel, the DNS record and the Access application of the [T3 site](features.md#t3-site), `t3-<machine>.<zone>`. A machine without kitshn needs a Cloudflare tunnel of its own to `http://127.0.0.1:3773`: create it in Cloudflare Zero Trust, put an Access application in front, and run `sudo cloudflared service install <tunnel-token>` on the machine.

Guest links and the links of `t3 pair` need the address in `T3CODE_TUNNEL_PAIRING_URL`. Without it, a server without T3 Connect has no guest links, and `t3 pair` prints its local address. `t3 service install` and `t3 update` replace only the unit file, so this drop-in file stays after an update:

```sh
mkdir -p ~/.config/systemd/user/t3code.service.d
cat > ~/.config/systemd/user/t3code.service.d/tunnel.conf <<'EOF'
[Service]
Environment=T3CODE_TUNNEL_PAIRING_URL=https://t3-<machine>.<zone>
EOF
systemctl --user daemon-reload && systemctl --user restart t3code.service
```

## Guest links through Cloudflare Access

A guest link on a tunnel host needs two Cloudflare Access applications of its own: an Allow application for the guest page and routes, and a Bypass application for the public web build files. A host from the time of the portal still has both. For a new host, make them by hand. See [Guest links over the tunnel](features.md#guest-links-over-the-tunnel).

The guest page loads only these paths. A real load of the page and the guest code give the list.

| Path                    | What                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| `/guest`                | The page. The server answers with `index.html`.                          |
| `/api/guest/*`          | The guest routes: join, session, messages, stream, items, files, images. |
| `/assets/*`             | The web build: scripts, styles, fonts, workers.                          |
| `/apple-touch-icon.png` | The start screen logo.                                                   |
| `/favicon.ico`          | The tab icon.                                                            |
| `/manifest.webmanifest` | The app manifest. Without it, the browser only logs an error.            |

The page opens no WebSocket and calls no other route. `GuestPage.browser.test.tsx` and `runtime.browser.test.ts` check that it opens no environment connection. When this list changes, change `scripts/fork-guest-access-check.ts` and the Access applications of each host too.

All guest requests go to the same origin, with the browser's cookies. So the Access cookie of the guest login also covers `/api/guest/*`.

The build files (`/assets/*` and the three files in the root) are the public open-source web build and hold no data. The owner page loads the same files. The `CF_Authorization` cookie of a host holds the token of one application at a time, and a script cannot follow a redirect to the Access login. So an Allow application on the build files breaks the owner page, and a Bypass application does not.

The owner Access application of the host keeps every other path. Access uses the application with the most specific path, so the two guest applications apply only to the paths above.

The guest application has its own token, which replaces the owner token in the cookie of the host. If the owner opens a guest link in the owner browser, the next owner page asks for the owner login again. Open guest links in a private window.

### Change it

Change the guest applications in Cloudflare Zero Trust, under Access. Change the rate limit rule in the Cloudflare dashboard of the zone, under Security > Security rules. Turn on guest links for a machine with `guestSharingEnabled`, in Settings > Labs or with `kitshn op t3.set_setting`.

- Limit `/api/guest/` with a rate limit rule of the zone, for example 100 requests per 10 seconds per IP address, then a block of 10 seconds. One open guest page sends one stream request, plus one request for each row or image that the guest opens.

### Check it

1. Without a login, run the check. The build files must be open, and every other path must stop at Access:

   ```sh
   node scripts/fork-guest-access-check.ts https://t3-<machine>.<zone>
   ```

2. Open a guest link in a private window and log in with a one-time PIN. Copy the value of the `CF_Authorization` cookie of the host from the developer tools. Run the check again with it. The owner paths must still stop at Access, and the server must refuse the guest routes with its own 403:

   ```sh
   T3_GUEST_ACCESS_COOKIE='<cookie value>' node scripts/fork-guest-access-check.ts https://t3-<machine>.<zone>
   ```

- If the page says that the link is not valid after the Access login, open the guest link again. The Access login can drop the part of the link after `#`.
- A guest Access login does not open the owner paths. Access checks each application on its own, and on the server only the kitshn grants open them.

## Central build caches

Set `T3_FORK_CENTRAL_BUILD_CACHE=1` before running Vite tools. It defaults off. Set `XDG_CACHE_HOME` to choose a base outside the checkout; otherwise the base is `~/.cache`.

- Vite uses `t3-vite/<SHA-256 of canonical checkout path>/<app>`. All owned Vite configs and Astro's embedded one use the same helper.

```sh
node scripts/fork-build-cache-prune.ts --dry-run
node scripts/fork-build-cache-prune.ts --days 14
```

Prune removes the central workspace folders of missing checkouts and of expired last-use records. It also removes the Gradle folders (`t3-gradle/workspaces`) that builds of the old phone app left. The script reports allocated bytes removed (or planned); filesystem clones and compression can change the actual free-space gain. It never removes anything in a checkout, follows payload links, or removes unknown/unregistered folders. It does not clean legacy local outputs.

Vite holds a PID lock for the tool process. Live or unrecognized locks block removal; dead-PID locks do not. Builds and pruning share a short `.gate` directory lock. A concurrent setup fails safely: retry it. The next Vite build or prune removes a gate that a crashed process left more than 30 seconds ago. No background cleanup is installed.

## Nitro APK build

`.github/workflows/fork-android-nitro.yml` ("Fork Android Nitro") adds `t3nitro-<version>.apk` to the release after each successful Fork Release of main. It is a local Gradle build with `scripts/fork-android-nitro-apk.sh` for arm64, so the fork needs no Google Play account. How users install it: [Nitro APK](features.md#nitro-apk).

- It runs outside the Fork Release concurrency group, so the slow build never delays the next release. A newer release cancels a build that still runs. An older release that finishes late can cancel the newer build too; the next release that changes the app makes up for it.
- It calls `fork-android-plan.yml` to find the release and to check what changed. It builds only when the app changed since the newest earlier release with a Nitro APK, by the `paths` that it passes. Otherwise it skips and names that release in a notice. `scripts/apk-mirror/worker.test.ts` proves that no filter takes the APKs of the old app, which older releases still hold.
- To force a build for a release, run it by hand on main with the input `release_tag`, for example `gh workflow run fork-android-nitro.yml -R Yarden-zamir/t3code --ref main -f release_tag=<tag>`. It never replaces an APK that the release already has, only an unfinished upload. To replace a finished one, delete it from the release first.
- It only uploads to an existing release, and never creates one. A failure marks only this workflow. A run from a branch uploads the APK as a workflow artifact. A manual run for one release has a concurrency group of its own, so it never cancels the build of the newest release.
- After each main run of Fork CI, Fork Release or Fork Android Nitro, `.github/workflows/fork-actions-cache-prune.yml` deletes the caches that a newer entry of the same key prefix replaces. Without it, the caches pass GitHub's 10 GB limit, and eviction drops entries that a build still restores.
- The fork key in `_shared/android-signing/` signs the APK. The repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS` hold the same key. Only the job "Sign" of `fork-android-publish.yml` sees them. It runs `scripts/fork-android-apk.sh sign` on a fresh runner without code of the build, and signs only the package that its caller names. The job that builds can only read, and its only secret is the Firebase config. Android refuses an update with another key, so do not replace the key.
- Upstream's mobile workflows need Expo, Google Play or Blacksmith runners. They are disabled on the fork. After a sync that adds a `mobile-*` workflow, disable it with `gh workflow disable "<name>" -R Yarden-zamir/t3code`.
- The package is `com.yardenzamir.t3code.nitro`. The Gradle property `nitroApplicationId` sets it, and `apps/mobile-nitro/android/app/fork.gradle` then adds the fork's name, icon and link scheme. A build without the property is upstream's app.
- The Kotlin namespace stays `com.t3tools.nitrotrial`. Native code that names a class must write that prefix. A name made from `context.packageName` works only in upstream's build. After an upstream merge, search the Kotlin files for `packageName}.`; only `.fileprovider` may follow it.
- The app also builds when `apps/mobile/` changes, because Nitro uses its icons, terminal files and translations.
- The version code is the last number of the release version, for example 9350000. Fork Release makes it from its run number, so it grows with each release, also over a new upstream version. Android allows at most 2100000000. A run number restarts when `fork-release.yml` gets another file name, so start above the last version code then.
- The secret `FORK_ANDROID_GOOGLE_SERVICES_JSON` holds the `google-services.json` of the fork's Firebase project. The build uses it only if it has an entry for the Nitro package. Without that entry, or with an empty secret, the run shows a warning and the APK has no push. The script stops if `android/app/google-services.json` exists already, and never replaces that file.
- The build cache has its own key, `fork-nitro-android-v1-<native fingerprint>`. Do not use `setup-gradle` here: it also keeps downloads, which fill the 10 GB.
- An `ubuntu-24.04` runner is enough. On 2026-12-30 the job took 21 minutes without the cache and 6 minutes with it. The build used at most 9 of 16 GB memory and left 70 GB of the disk free. The cache takes 277 MB of the 10 GB that all caches of the repository share, so it holds only compiler results and no downloads.

### Check the takeover

The [assistant panel](features.md#android-assistant-panel) uses internals of Nitro UI in `RuntimeHandover.kt`. `forkAssistantRuntime.test.ts` keeps a hash of each framework file that this depends on, and fails when an update changes one. Then:

1. Compare the file with its last version. Change `RuntimeHandover.kt` if it relied on what changed. The comments there say on what.
2. Build the APK and install it on an emulator that has T3 Nitro as the digital assistant. Run `scripts/fork-check-assistant-takeover.sh <serial>`. It force-stops the app, opens the panel, opens the app, and fails when the app started twice or stopped.
3. Put the new hash into the test.

The rules for what the panel may capture are Kotlin. `./gradlew :app:testReleaseUnitTest` in `apps/mobile-nitro/android` tests them, after `vp run prepare:native`. Fork Android Nitro runs it before it publishes an APK.

## Android emulator on a Mac

1. Use the T3 Device panel first: `device_list`, then `device_open`. Follow its returned AgentDevice command and target arguments.
2. If it reports "Android unavailable", raise the [tool blocker](#tool-blockers) before any fallback. On bigMac, the SDK with its tools is at `~/Library/Android/sdk`, where T3 Code looks by itself. If the app still misses it, set `ANDROID_HOME`, then restart the T3 desktop app with the owner's approval:

   ```sh
   launchctl setenv ANDROID_HOME "$HOME/Library/Android/sdk"
   ```

3. For Gradle and native-client builds, set both SDK variables. Put the worktree's `vp` folder on PATH:

   ```sh
   export ANDROID_HOME="$HOME/Library/Android/sdk"
   export ANDROID_SDK_ROOT="$ANDROID_HOME"
   export PATH="$PWD/node_modules/.bin:$PATH"
   ```

4. Follow `test-t3-mobile` with copied backend data. The test AVD is `t3-android-app`, port `5590`, device `emulator-5590`.

Use these raw-emulator steps only after the owner approves a workaround:

- A failed snapshot can leave a black screen. Stop only the test emulator, then start without a snapshot:

  ```sh
  "$ANDROID_HOME/platform-tools/adb" -s emulator-5590 emu kill < /dev/null
  setopt NO_BG_NICE
  "$ANDROID_HOME/emulator/emulator" -avd t3-android-app -port 5590 -no-snapshot -no-window &
  ```

  `NO_BG_NICE` is a zsh option. It prevents macOS from throttling the background emulator until it freezes.

- Turn off stylus handwriting before typing, or its tutorial can take the input:

  ```sh
  "$ANDROID_HOME/platform-tools/adb" -s emulator-5590 shell settings put secure stylus_handwriting_enabled 0 < /dev/null
  ```

- Close stdin on every `adb shell` command with `< /dev/null`; otherwise agent shells can hang.
- `adb shell input text` drops long strings. Send text in parts of 12 characters.
- Move the floating Expo dev menu button away before tapping a header check button that it covers.

## Secrets and variables

| Name                                                                                    | Kind                                   | Use                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CSC_LINK`, `CSC_KEY_PASSWORD`                                                          | secret                                 | macOS signing certificate. See [macOS signing](#macos-signing).                                                                                                                                                    |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`             | secret                                 | Signing key of the Nitro APK. See [Nitro APK build](#nitro-apk-build).                                                                                                                                             |
| `FORK_SYNC_TOKEN`                                                                       | secret                                 | Fine-grained token for this repository with Contents and Workflows read and write. Fork Release uses it for the release tag: `GITHUB_TOKEN` cannot create a tag on a commit whose workflow files differ from main. |
| `KITSHN_GITHUB_TOKEN`                                                                   | secret, optional                       | Lifts GitHub's request limit for the [APK mirror](features.md#nitro-apk).                                                                                                                                          |
| `CLERK_PUBLISHABLE_KEY`, `CLERK_JWT_TEMPLATE`, `CLERK_CLI_OAUTH_CLIENT_ID`, `RELAY_URL` | variable, optional                     | T3 Connect config. Without them, the build has no T3 Connect.                                                                                                                                                      |
| `T3_FORK_CENTRAL_BUILD_CACHE`, `XDG_CACHE_HOME`                                         | environment of a local build, optional | Opt in to [central build caches](#central-build-caches), and choose their base directory.                                                                                                                          |
