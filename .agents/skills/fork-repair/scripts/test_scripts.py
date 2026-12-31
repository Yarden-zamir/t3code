"""Run: uv run --no-project --with pytest==9.1.1 pytest -q .agents/skills/fork-repair/scripts"""

import datetime
import sys

import pytest

import checks
import common
import failed_run
import fork_tests
import i18n
import lockfile
import resolve
import shared_files
import sync_cost
import worktree

NOW = datetime.datetime(2026, 10, 23, 8, 58, 30, tzinfo=datetime.UTC)


def test_select_tests_keeps_only_test_files():
    changed = [
        "apps/server/src/a.ts",
        "apps/server/src/a.test.ts",
        "apps/web/src/b.browser.test.tsx",
        "apps/web/src/b.test.tsx",
        "README.md",
        "apps/server/src/a.test.ts",
        "apps/mobile/src/c.test.ts",
        "apps/mobile-nitro/src/c.test.ts",
    ]
    assert fork_tests.select_tests(changed) == [
        "apps/mobile-nitro/src/c.test.ts",
        "apps/server/src/a.test.ts",
        "apps/web/src/b.browser.test.tsx",
        "apps/web/src/b.test.tsx",
    ]


def test_make_chunks_runs_web_tests_separately_and_respects_the_size():
    files = [f"apps/server/{index}.test.ts" for index in range(5)] + ["apps/web/src/x.test.ts"]
    chunks = fork_tests.make_chunks(files, 2)
    assert [(chunk.group, len(chunk.files)) for chunk in chunks] == [("root", 2), ("root", 2), ("root", 1), ("web", 1)]
    assert sorted(file for chunk in chunks for file in chunk.files) == sorted(files)


def test_resume_past_last_chunk_fails(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(common, "repo_root", lambda: tmp_path)
    monkeypatch.setattr(common, "log_dir", lambda name: tmp_path)
    (tmp_path / "one.test.ts").touch()
    manifest = tmp_path / "manifest"
    manifest.write_text("one.test.ts\n")
    monkeypatch.setattr(sys, "argv", ["fork_tests", "--files", str(manifest), "--from-chunk", "2", "--dry-run"])
    with pytest.raises(SystemExit) as error:
        fork_tests.main()
    assert error.value.code == 2
    assert "--from-chunk 2 exceeds the last chunk (1)" in capsys.readouterr().err


def test_filter_prefixes_applies_only_then_exclude():
    files = ["apps/server/a.test.ts", "apps/web/b.test.ts", "packages/c.test.ts"]
    assert fork_tests.filter_prefixes(files, [], []) == files
    for prefix in ("apps/server/", "apps/web/"):
        selected = fork_tests.filter_prefixes(files, [prefix], [])
        remaining = fork_tests.filter_prefixes(files, [], [prefix])
        assert selected == [file for file in files if file.startswith(prefix)]
        assert sorted(selected + remaining) == files
    assert fork_tests.filter_prefixes(files, ["apps/"], ["apps/server/"]) == ["apps/web/b.test.ts"]


def test_web_command_runs_from_apps_web_with_relative_paths():
    command, folder = fork_tests.command("vp", fork_tests.Chunk("web", ("apps/web/src/x.test.ts",)))
    assert folder == "apps/web/"
    assert command == ["vp", "test", "run", "--project", "unit", "--project", "browser", "src/x.test.ts"]


def test_smaller_size_and_chunk_size_bounds():
    assert fork_tests.smaller_size(20) == 5
    assert fork_tests.smaller_size(1) == 1
    with pytest.raises(ValueError):
        fork_tests.chunked(["a"], 0)


def test_jobs_share_the_cpus():
    assert fork_tests.worker_limit(18, 4) == 4
    assert fork_tests.worker_limit(2, 4) == 1


def test_names_use_utc_date_and_time():
    local = NOW.astimezone(datetime.timezone(datetime.timedelta(hours=3)))
    assert worktree.names("sync", local, None) == ("fork-sync/2026-10-23-0858", "fork-sync-2026-10-23-0858")
    assert worktree.names("fix", NOW, "vite-import") == (
        "fork-fix/2026-10-23-0858-vite-import",
        "fork-fix-2026-10-23-0858",
    )


@pytest.mark.parametrize("topic", [None, "", "Has Space", "-lead", "a/b"])
def test_fix_names_reject_bad_topics(topic):
    with pytest.raises(ValueError):
        worktree.names("fix", NOW, topic)


def test_parse_run_ref_accepts_ids_and_urls():
    assert failed_run.parse_run_ref("39918728446", "o/r") == failed_run.RunRef("o/r", "39918728446")
    url = "https://github.com/Yarden-zamir/t3code/actions/runs/39918728446/job/1"
    assert failed_run.parse_run_ref(url, "o/r") == failed_run.RunRef("Yarden-zamir/t3code", "39918728446")
    with pytest.raises(ValueError):
        failed_run.parse_run_ref("https://github.com/o/r/pull/1", "o/r")


def test_clean_line_strips_bom_timestamp_and_colors():
    raw = "Merge upstream\tUNKNOWN STEP\t﻿2026-10-23T07:35:31.8531937Z \x1b[36;1mgit fetch\x1b[0m"
    assert failed_run.clean_line(raw) == ("Merge upstream", "git fetch")
    assert common.strip_ansi("\x1b]8;;http://x\x07link") == "link"


def test_failed_step_output_skips_the_script_echo_and_other_steps():
    lines = [
        "##[group]Run actions/checkout@v6",
        "checkout noise",
        "##[endgroup]",
        "##[group]Run set -euo pipefail",
        "set -euo pipefail",
        "##[endgroup]",
        "CONFLICT (content): Merge conflict in a.ts",
        "",
        "##[error]Process completed with exit code 1.",
        "##[group]Run later step",
    ]
    assert failed_run.failed_step_output(lines, 10) == [
        "CONFLICT (content): Merge conflict in a.ts",
        "##[error]Process completed with exit code 1.",
    ]
    assert failed_run.failed_step_output(["a", "b", "c"], 2) == ["b", "c"]


def test_shared_files_and_diff_names():
    assert shared_files.shared(["a", "b", "c"], ["c", "a", "d"]) == ["a", "c"]
    assert shared_files.diff_file_name("apps/web/x.ts") == "apps__web__x.ts.diff"


def test_lockfile_rebuild_finds_only_versions_that_no_side_locked():
    upstream = "  a@1.0.0:\n    resolution: {integrity: sha512-a1}\n  b@2.0.0:\n    resolution: {integrity: sha512-b2, tarball: file:b.tgz}"
    fork = "  c@3.0.0:\n    resolution: {integrity: sha512-c3}"
    assert lockfile.integrities(upstream) == {"sha512-a1", "sha512-b2"}
    assert lockfile.new_integrities(upstream + "\n" + fork, upstream, fork) == frozenset()
    rebuilt = upstream.replace("sha512-a1", "sha512-a2")
    assert lockfile.new_integrities(rebuilt, upstream, fork) == {"sha512-a2"}


def test_sync_branches_run_knip_and_fix_branches_run_fork_check():
    sync = [name for name, _ in checks.steps("vp", "fork-sync/x")]
    fix = [name for name, _ in checks.steps("vp", "fork-fix/x")]
    assert sync[-1] == "knip" and "fork:check" not in sync
    assert fix[-1] == "fork:check" and "knip" not in fix
    assert sync[:2] == fix[:2] == ["install", "check"]


def test_active_upstream_workflows_skips_fork_kept_disabled_and_dynamic_ones():
    workflows = [
        {"path": ".github/workflows/ci.yml", "state": "active"},
        {"path": ".github/workflows/release.yml", "state": "disabled_manually"},
        {"path": ".github/workflows/fork-ci.yml", "state": "active"},
        {"path": ".github/workflows/agent-context-budget.yml", "state": "active"},
        {"path": "dynamic/pages/pages-build-deployment", "state": "active"},
        {"path": ".github/workflows/a-new.yml", "state": "active"},
    ]
    assert checks.active_upstream_workflows(workflows) == ["a-new.yml", "ci.yml"]


def test_lint_errors_keep_only_error_lines():
    log = "a.ts:1:1: warning x(y): noise\nb.ts:2:3: error: Identifier `x` has already been declared\nc.ts:4:5: error t3code(z): cut it"
    assert checks.lint_errors(log) == [
        "b.ts:2:3: error: Identifier `x` has already been declared",
        "c.ts:4:5: error t3code(z): cut it",
    ]


def test_i18n_merge_takes_the_key_union_and_keeps_removals():
    base = {"kept": "a", "removed_upstream": "b", "removed_fork": "c", "changed_both": "d", "changed_fork": "e"}
    ours = {"kept": "a", "removed_upstream": "b", "changed_both": "fork", "changed_fork": "fork", "fork_new": "f"}
    theirs = {"upstream_new": "u", "kept": "a", "removed_fork": "c", "changed_both": "upstream", "changed_fork": "e"}
    merged, both_changed = i18n.merge(base, ours, theirs)
    assert list(merged.items()) == [
        ("upstream_new", "u"),
        ("kept", "a"),
        ("changed_both", "upstream"),
        ("changed_fork", "fork"),
        ("fork_new", "f"),
    ]
    assert both_changed == ["changed_both"]
    assert i18n.is_catalog("apps/mobile/src/i18n/translations/de.json")
    assert not i18n.is_catalog("apps/web/src/i18n/locales.ts")


CONFLICT = "a\n<<<<<<< HEAD\nfork\n||||||| base\nold\n=======\nup\n>>>>>>> upstream/main\nb\n<<<<<<< HEAD\nf2\n=======\nu2\n>>>>>>> upstream/main\n"


@pytest.mark.parametrize(
    ("mode", "expected"),
    [
        ("ours", "a\nfork\nb\n"),
        ("theirs", "a\nup\nb\n"),
        ("theirs+ours", "a\nup\nfork\nb\n"),
    ],
)
def test_resolve_keeps_the_chosen_sides_and_leaves_later_hunks(mode, expected):
    result = resolve.resolve(CONFLICT, 1, mode)
    assert result.startswith(expected)
    assert resolve.resolve(result, 1, "ours+theirs").endswith("b\nf2\nu2\n")


def test_resolve_replaces_a_hunk_and_rejects_a_missing_one():
    assert resolve.resolve(CONFLICT, 2, "@", "x\n").endswith("b\nx\n")
    with pytest.raises(ValueError):
        resolve.resolve(CONFLICT, 3, "ours")


def test_sync_cost_reads_conflicts_and_separates_generated_files():
    assert sync_cost.parse_conflicts("0" * 40 + "\0") == []
    paths = sync_cost.parse_conflicts("0" * 40 + "\0apps/web/src/a.ts\0pnpm-lock.yaml\0")
    assert [sync_cost.is_generated(path) for path in paths] == [False, True]
    assert sync_cost.is_generated("apps/web/src/i18n/translations/de.json")


def test_sync_cost_weekly_rate_counts_only_files_by_hand():
    day = datetime.date(2026, 12, 21)
    syncs = [
        sync_cost.Sync("a", day, 300, ("x.ts", "y.ts"), ("pnpm-lock.yaml",)),
        sync_cost.Sync("b", day, 200, (), ()),
    ]
    assert [line.split() for line in sync_cost.weekly(syncs)[1:]] == [
        ["2026-W52", "2", "500", "2", "4"],
        ["total", "2", "500", "2", "4"],
    ]


def test_sync_cost_of_a_branch_adds_up_every_upstream_merge():
    day = datetime.date(2026, 12, 21)
    syncs = [sync_cost.Sync("a", day, 90, ("x.ts",), ()), sync_cost.Sync("b", day, 10, (), ("pnpm-lock.yaml",))]
    assert sync_cost.branch_summary(syncs) == [
        "Sync cost of 2 upstream merges: 1 file by hand, 1 generated, 100 upstream commits.",
        "  x.ts",
    ]
    assert sync_cost.branch_summary([]) == ["Sync cost: this branch adds no upstream merge."]
