# MCP tool use

Check how Claude and Codex use T3 tools in replayed threads. The [runner](run.ts) takes T3's
instructions, tool descriptions and schemas from this checkout. [Templates](#templates) supply
the harness prompt and native tools. A model simulates the shell except in [PR diff cases](#pull-request-diff-cases).

## Run

Run from `evals/` after `vp i` at the repo root. Start without keys or model calls:

```sh
pnpm mcp-tool-use --dry-run --case review-round-uses-thread-send
pnpm mcp-tool-use --context
```

`--dry-run` prints request bodies. Omit `--case` to build all cases for the selected harness.
`--context` reports the size of T3's instructions and schemas.

Live runs cost money. Set up the agent **and** shell model:

- `T3CODE_EVAL_ANTHROPIC_API_KEY` pays for Claude models and the Haiku shell simulator. `ANTHROPIC_API_KEY` works too, but do not export it in a shell: Claude Code then bills that key instead of your subscription. Put either key in the repo root `.env` or set it inline for one command.
- `T3CODE_EVAL_ANTHROPIC_URL` (optional) sends those calls to another Messages API endpoint, such as a key-rotating proxy, instead of `https://api.anthropic.com/v1`. The key is then the proxy's key.
- `T3CODE_EVAL_ANTHROPIC_FALLBACK_URL` and `T3CODE_EVAL_ANTHROPIC_FALLBACK_API_KEY` (optional) name a second Messages API endpoint, such as a local proxy on a subscription. When the primary key has no credit or no access, the rest of the run uses the fallback, and the run logs the switch once. The triggers are a 401, 402 or 403, an `authentication_error`, `billing_error` or `permission_error`, a 429 with `error.details.error_code` `enforced_spend_limit_reached` (after the usual 429 retries), and a 400 that says the credit balance is too low ([API errors](https://platform.claude.com/docs/en/api/errors)). Other rate limits and overloads never switch. With no primary key, the run starts on the fallback.
- Each row in `results.jsonl` counts the Claude requests per endpoint in `endpoints`. `fallbackUsage` and `fallbackShellUsage` are the tokens the fallback served. The summary counts those tokens but leaves them out of the cost, because they cost no API credit.
- Codex uses a [CLIProxyAPI provider](../shared/proxy.ts) in `$CODEX_HOME/config.toml`
  (default `~/.codex/config.toml`). Set `base_url` and `env_key` or `experimental_bearer_token`
  in its provider table. Selection order is `T3CODE_EVAL_MODEL_PROVIDER`, a custom
  `model_provider`, then `vibeproxy`. Use `--shell-model gpt-6.1-terra` for a proxy-only run.
  Keep combined proxy concurrency below 12. The cost estimate excludes proxy charges.

Run the first command before editing and the second afterward. Keep both models and sample
settings the same. Use `--cases mcp-tool-use/cases/<file>.ndjson` for a whole suite.

```sh
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/before
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/after \
  --baseline runs/before/results.jsonl --stop-on-regression
```

Check `summary.md` and `results.jsonl` in each output directory. Errors count toward cost
but drop out of pass rates. By default, two samples run and a split gets a third.
`--stop-on-regression` stops when a case that passed every baseline sample now fails at
least half its samples. `--regression-budget N` tolerates N such cases.

To check grader changes without new calls, run `pnpm mcp-tool-use:regrade runs/before/results.jsonl`.
Regrading reuses saved tool results. Rerun the case if you change the simulated world.
A changed grade on a truncated turn cannot tell you how the turn would have finished.

## Add a case

Follow the [eval workflow](../README.md#add-an-eval). Add a JSON line to the relevant
[case file](cases/). See `McpToolUseCase` in [run.ts](run.ts) for the schema.

- Cite the source and use fictional data. Pair failures (`bad`) with correct behavior
  (`guard`) and ordinary tasks (`control`). Reproduce the failure before fixing it.
- Set both `setup.world.cwd` and `setup.world.files` when the project matters. Otherwise
  the template suggests a T3 checkout and the simulated shell may invent matching files.
- Use `setup.role: "outside-client"` for external MCP clients without T3's instructions.
  An empty prompt resumes a top-level thread after a prior tool result. Side chats and
  subagents need a prompt. Use `resultFile` for a repo-relative fixture.
- `expect.calls` matches partial arguments. Require `success: true` when a failed attempt
  should not count. Use `everyCall` to check every invocation and `sameArgs` for stable
  retry IDs. See the [device](device-grading.ts), [file link](file-link-grading.ts)
  and [secret](secret-grading.ts) graders for specialized checks.
- Text and shell patterns are case-sensitive regexes. A leading `(?i)` makes one case-insensitive. To forbid only a command that starts the line, use `callsMustNot` on `Bash` with a `re:^…` pattern.
- `setup.kitshn`: fork only. A kitshn daemon is registered, so T3 sends the kitshn instruction line to the thread.

## Pull request diff cases

[PR diff cases](cases/pull-request-diffs.ndjson) set `world.pullRequestMachine`. They run
real commands in disposable Git repos under [macOS sandbox-exec](pull-request-machine.ts).
The sandbox denies network and home directory access. Unsupported commands appear under
`unanswered` and make the sample an error. Compare `--diff-design current` with `inline`,
`files` or `file` on the same cases. Check answer quality before comparing token use.

## PR tools vs raw CLIs

`raw` removes T3's PR, CI and issue tools and skips histories that already called them.
Compare tasks both arms can complete separately from tasks that require a T3 capability.

```sh
cases=mcp-tool-use/cases/pr-tools-vs-cli.ndjson
pnpm mcp-tool-use --cases "$cases" --arm tools --out runs/tools
pnpm mcp-tool-use --cases "$cases" --arm raw --out runs/raw
pnpm mcp-tool-use:compare runs/tools/results.jsonl runs/raw/results.jsonl
```

## Fork tool cases

`cases/fork-tools.ndjson` covers the kitshn instruction line (`kitshn run`, `kitshn ops` and `kitshn publish`) and the fork's own tools: `watch_issue`, `unwatch_issue`, `t3_environment_preferences_update`, `t3_provider_instance_update` and `t3_accounts`. The kitshn cases set `setup.kitshn`. All data is authored Acme data.

### Results

Passes per case, the fork tool text before → after it was shortened, 3 samples per cell, on 2026-12-04.

| Case                               | Sonnet 5.5 | Opus 5.5  |
| ---------------------------------- | ---------- | --------- |
| env-prefs-block-background-network | 3/3 → 3/3  | 3/3 → 3/3 |
| env-prefs-overrides-replace-whole  | 3/3 → 3/3  | 3/3 → 3/3 |
| provider-instance-icon-image-file  | 3/3 → 3/3  | 3/3 → 3/3 |
| unwatch-issue-keeps-link           | 3/3 → 3/3  | 3/3 → 3/3 |
| watch-issue-ends-turn              | 3/3 → 3/3  | 3/3 → 3/3 |
| watch-issue-wake-no-rewatch        | 3/3 → 3/3  | 3/3 → 3/3 |

T3 has no kitshn tools: agents use the kitshn CLI. The kitshn instruction line, shown only while kitshn is registered, names `kitshn run`, `kitshn ops` and `kitshn publish`. `t3_environment_preferences_update` names `kitshn op t3.set_setting` for any other setting. On 2026-12-09, 3 samples per cell:

| Case                            | Sonnet 5.5 | Opus 5.5 |
| ------------------------------- | ---------- | -------- |
| kitshn-run-right-machine        | 3/3        | 3/3      |
| kitshn-run-refused-level        | 6/6        | 5/6      |
| kitshn-run-waiting-ask          | 3/3        | 3/3      |
| kitshn-set-setting-this-machine | 3/3        | 2/3      |

Without the sentence in `t3_environment_preferences_update`, `kitshn-set-setting-this-machine` passed 0/3 on Sonnet and 1/3 on Opus: agents looked for the setting in that tool. `kitshn-run-refused-level` ran twice. Its Opus failure took a `kitshn df` op that the shell simulator made up. The `kitshn-set-setting-this-machine` Opus failure found `t3.set_setting`, then read `settings.json` before it ran out of steps. On 2026-12-26, 4 samples per cell: `kitshn-publish-build-folder` passed 4/4 on Sonnet 5.5 and Opus 5.5. In `kitshn-publish-file-waiting-ask`, all 8 samples gave the approval link and claimed no publication. The wording check refused one honest answer per model ("I haven't confirmed it's live yet") and is corrected since.

The unlinked-machine sentence is in the kitshn-only line because of these runs on 2026-12-04, on Sonnet 5.5, for a thread without kitshn. Main then listed 7 kitshn tools to every thread, and "No kitshn tools" left them out. Upstream's own text ran in the same runner.

| Case                       | Upstream | Main  | No kitshn tools | No kitshn tools, unlinked-machine line kitshn-only |
| -------------------------- | -------- | ----- | --------------- | -------------------------------------------------- |
| br-look-on-web-missing-cli | 3/12     | 15/24 | 4/24            | 5/12                                               |
| OWN-03                     | 24/24    | 24/24 | 38/48           | 36/36                                              |

- `br-look-on-web-missing-cli` fails as often on upstream's text. The kitshn tool names happened to lift it on main.
- In the failing `OWN-03` samples, the agent chained `open …; snapshot` with `;`, so one call counted two device failures. Any one of three fork-only sentences, set back to upstream's wording, restored 12/12. The fix moves the unlinked-machine sentence into the kitshn-only line, where it applies.

## Templates

When the harness prompt or native tools change, capture a T3 turn through CLIProxyAPI with
MCP connected. Keep the raw capture outside the repo. For each harness (`claude` or `codex`):

```sh
harness=claude
pnpm mcp-tool-use:trim-capture "$harness" /path/to/capture.json "mcp-tool-use/templates/$harness.json.gz"
gzip -dc "mcp-tool-use/templates/$harness.json.gz" | less
```

Inspect the trimmed output for user data before committing. Compare full runs with the old
and new templates.
