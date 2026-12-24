#!/usr/bin/env bash
# Reruns the starved macOS job of the newest nightly's Fork Release run and waits for it.
# Called by .github/workflows/fork-release-macos-catchup.yml. See docs/fork/operations.md "Fork Release".
# Env: GH_TOKEN, GH_REPO, MAC_JOB, MAC_MANIFEST. Optional: KITSHN_JOB, POLL_SECONDS,
# BACKOFF_SECONDS, MAX_BACKOFF_SECONDS, DEADLINE_SECONDS.
# It never starts a new Fork Release run. It reruns only the macOS job, or KITSHN_JOB when that ran:
# the macOS job depends on it, so GitHub reruns both, and a Mac that is back online builds first.
set -euo pipefail

: "${GH_REPO:?}" "${MAC_JOB:?}" "${MAC_MANIFEST:?}"
poll="${POLL_SECONDS:-60}"
backoff="${BACKOFF_SECONDS:-600}"
max_backoff="${MAX_BACKOFF_SECONDS:-3600}"
# The job limit is 6 hours. Past this cap, the next trigger continues.
deadline=$((SECONDS + ${DEADLINE_SECONDS:-18000}))

say() {
  echo "$1"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then echo "$1" >>"$GITHUB_STEP_SUMMARY"; fi
}

# The GitHub API sometimes answers with a 502. Try each call 3 times.
gh_retry() {
  local attempt out
  for attempt in 1 2 3; do
    if out="$(gh "$@")"; then
      printf '%s\n' "$out"
      return 0
    fi
    [[ "$attempt" == 3 ]] || sleep "$poll"
  done
  return 1
}

# Only the newest nightly counts: the macOS updater offers only the newest one.
newest_nightly() {
  gh_retry release list --exclude-drafts --limit 30 --json tagName |
    jq -r '[.[] | select(.tagName | contains("-nightly."))][0].tagName // empty'
}

past_deadline() {
  if ((SECONDS >= deadline)); then
    say "Nightly $tag: the time cap of this catch-up ended. The next trigger continues."
    return 0
  fi
  return 1
}

tag="$(newest_nightly)"
[[ -n "$tag" ]] || {
  say "No nightly release found."
  exit 0
}

while true; do
  current="$(newest_nightly)"
  if [[ "$current" != "$tag" ]]; then
    say "Nightly $current replaces $tag. Stop."
    exit 0
  fi
  release="$(gh_retry release view "$tag" --json targetCommitish,assets)"
  if jq -e --arg name "$MAC_MANIFEST" 'any(.assets[]; .name == $name)' <<<"$release" >/dev/null; then
    say "Nightly $tag has its macOS files. Nothing to do."
    exit 0
  fi
  past_deadline && exit 0
  sha="$(jq -r .targetCommitish <<<"$release")"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || {
    echo "Release $tag targets '$sha', not a commit SHA." >&2
    exit 1
  }

  # A rerun waits in the concurrency group of main and would replace a waiting push run.
  # Limit: a push between this check and the rerun can cancel the rerun. That push builds a newer nightly.
  busy="$(gh_retry run list --workflow fork-release.yml --branch main --limit 50 --json databaseId,status |
    jq -r '[.[] | select(.status != "completed") | .databaseId] | join(" ")')"
  if [[ -n "$busy" ]]; then
    echo "Nightly $tag has no macOS files, but Fork Release runs $busy on main are not done. Wait."
    sleep "$poll"
    continue
  fi

  run_id="$(gh_retry run list --workflow fork-release.yml --branch main --commit "$sha" --limit 20 \
    --json databaseId,conclusion | jq -r '[.[] | select(.conclusion == "failure")][0].databaseId // empty')"
  [[ -n "$run_id" ]] || {
    say "Nightly $tag has no macOS files and no failed Fork Release run on main for $sha."
    exit 0
  }
  url="https://github.com/$GH_REPO/actions/runs/$run_id"

  run="$(gh_retry run view "$run_id" --json attempt,createdAt,jobs)"
  others="$(jq -r --arg mac "$MAC_JOB" '[.jobs[]
    | select(.conclusion != "success" and .conclusion != "skipped" and .name != $mac)
    | "\(.name) (\(.conclusion))"] | join(", ")' <<<"$run")"
  if [[ -n "$others" ]]; then
    say "Nightly $tag: run $url has other failed jobs: $others. The merge agent or the repair agent owns it."
    exit 0
  fi
  mac="$(jq -r --arg mac "$MAC_JOB" '[.jobs[] | select(.name == $mac) | .conclusion][0] // "missing"' <<<"$run")"
  # A job without a runner ends cancelled. A failed build is a code failure for the repair agent.
  if [[ "$mac" != "cancelled" ]]; then
    say "Nightly $tag: the job $MAC_JOB of run $url is '$mac', not cancelled. The repair agent owns a failed build."
    exit 0
  fi
  if jq -e '(now - (.createdAt | fromdateiso8601)) >= 7 * 24 * 3600' <<<"$run" >/dev/null; then
    say "Nightly $tag: run $url started more than 7 days ago."
    exit 0
  fi
  # The rerun downloads js-bundle from this run. It expires after a day.
  artifacts="$(gh_retry api "repos/$GH_REPO/actions/runs/$run_id/artifacts")"
  if ! jq -e 'any(.artifacts[]; .name == "js-bundle" and (.expired | not))' <<<"$artifacts" >/dev/null; then
    say "Nightly $tag: run $url cannot rerun, its js-bundle artifact is gone."
    exit 0
  fi

  attempt="$(jq -r .attempt <<<"$run")"
  job_id="$(jq -r --arg mac "$MAC_JOB" --arg kitshn "${KITSHN_JOB:-}" '
    [(.jobs[] | select(.name == $kitshn and .conclusion != "skipped")), (.jobs[] | select(.name == $mac)) | .databaseId][0]' <<<"$run")"
  gh_retry run rerun --job "$job_id" >/dev/null
  say "Nightly $tag: started attempt $((attempt + 1)) of the job $MAC_JOB of $url."

  # Wait for the macOS job of the new attempt.
  while true; do
    past_deadline && exit 0
    sleep "$poll"
    state="$(gh_retry run view "$run_id" --json attempt,jobs | jq -r --argjson attempt "$attempt" --arg mac "$MAC_JOB" '
      if .attempt <= $attempt then "starting"
      else ([.jobs[] | select(.name == $mac)][0] | if .status == "completed" then .conclusion else "running" end)
      end')"
    case "$state" in
      starting | running) ;;
      *) break ;;
    esac
  done
  say "Nightly $tag: attempt $((attempt + 1)) of the job $MAC_JOB ended '$state'."
  if [[ "$state" == "cancelled" ]]; then
    echo "Wait ${backoff}s before the next attempt."
    sleep "$backoff"
    backoff=$((backoff * 2 > max_backoff ? max_backoff : backoff * 2))
  fi
done
