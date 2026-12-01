#!/usr/bin/env bash
# Unattended blog publisher: turns recent Claude Code sessions into one EN+DE post,
# gates it (secret scan, astro check, build), opens a PR and merges it once CI is green.
#
#   DRY_RUN=1 scripts/auto-blog/run.sh   # generate + gate only, nothing leaves the machine
#   AUTOBLOG_MODEL=opus scripts/auto-blog/run.sh
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/blog-autopost"
WORK="$STATE_DIR/worktree"
STATE_FILE="$STATE_DIR/state.json"
DIGEST="$STATE_DIR/digest.md"
DRY_RUN="${DRY_RUN:-0}"

log() { printf '%s %s\n' "$(date -Is)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another run is active, exiting"; exit 0; }

SLUG="$(cd "$REPO" && gh repo view --json nameWithOwner --jq .nameWithOwner)"
REMOTE="https://github.com/$SLUG.git"
# HTTPS + gh credentials: works under systemd, where no ssh-agent is available.
git_remote() { git -c credential.helper= -c credential.helper='!gh auth git-credential' "$@"; }

cleanup() {
  [[ "$DRY_RUN" == "1" ]] && return
  git -C "$REPO" worktree remove --force "$WORK" 2>/dev/null || true
  git -C "$REPO" worktree prune
  rm -f "$DIGEST"
}
trap cleanup EXIT

# Push notification with the article link. The webhook URL is machine-local config:
# AUTOBLOG_NOTIFY_WEBHOOK in ~/.config/blog-autopost/env (Home Assistant webhook).
NOTIFY_ENV="${XDG_CONFIG_HOME:-$HOME/.config}/blog-autopost/env"
# shellcheck disable=SC1090
[[ -f "$NOTIFY_ENV" ]] && source "$NOTIFY_ENV"
SITE_URL="$(jq -r .siteUrl "$SCRIPT_DIR/config.json")"

notify_new_post() {
  local pr="$1" name title url
  [[ -n "${AUTOBLOG_NOTIFY_WEBHOOK:-}" ]] || return 0
  name="$(gh pr view "$pr" --repo "$SLUG" --json headRefName --jq '.headRefName | sub("^auto-post/"; "")')"
  title="$(gh pr view "$pr" --repo "$SLUG" --json title --jq '.title | sub("^post: "; "")')"
  url="$SITE_URL/blog/$name/"
  # Wait for the deploy, so the link works when tapped.
  for _ in $(seq 1 36); do
    [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url")" == "200" ]] && break
    sleep 10
  done
  jq -n --arg message "$title"$'\n'"$url" --arg url "$url" '{title: "Neuer Blogartikel", message: $message, url: $url}' |
    curl -fsS --max-time 10 -X POST -H 'Content-Type: application/json' --data @- "$AUTOBLOG_NOTIFY_WEBHOOK" >/dev/null &&
    log "push notification sent for $url"
}

# Merges a PR only after CI reported and passed. Never merges without checks.
merge_when_green() {
  local pr="$1" count=0
  for _ in $(seq 1 18); do
    count="$(gh pr checks "$pr" --repo "$SLUG" --json name --jq length 2>/dev/null || echo 0)"
    [[ "$count" -gt 0 ]] && break
    sleep 10
  done
  [[ "$count" -gt 0 ]] || { log "PR #$pr has no CI checks, not merging"; return 1; }
  gh pr checks "$pr" --repo "$SLUG" --watch --fail-fast --interval 20 >/dev/null || { log "PR #$pr checks failed"; return 1; }
  (cd "$STATE_DIR" && gh pr merge "$pr" --repo "$SLUG" --squash --delete-branch)
  log "PR #$pr merged, deploy and cross-post run on GitHub"
  notify_new_post "$pr" || log "push notification failed"
}

# --- 0. A leftover auto-post PR (failed CI, machine went to sleep) blocks new posts.
if [[ "$DRY_RUN" != "1" ]]; then
  open_pr="$(gh pr list --repo "$SLUG" --state open --json number,headRefName \
    --jq '[.[] | select(.headRefName | startswith("auto-post/"))][0].number // empty')"
  if [[ -n "$open_pr" ]]; then
    log "open auto-post PR #$open_pr found, retrying merge instead of writing a new post"
    merge_when_green "$open_pr" || die "PR #$open_pr needs attention: https://github.com/$SLUG/pull/$open_pr"
    exit 0
  fi
fi

# --- 1. Collect session material since the last successful run.
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
since="$(jq -r '.lastRun // empty' "$STATE_FILE" 2>/dev/null || true)"
set +e
bun "$SCRIPT_DIR/collect.ts" --since "$since" --out "$DIGEST"
collect_status=$?
set -e
case "$collect_status" in
  0) ;;
  3) log "not enough new session material, keeping it for the next run"; exit 0 ;;
  *) die "collect failed with status $collect_status" ;;
esac

# --- 2. Fresh worktree of origin/main, so the local checkout is never touched.
git_remote -C "$REPO" fetch --quiet "$REMOTE" main
git -C "$REPO" worktree remove --force "$WORK" 2>/dev/null || true
git -C "$REPO" worktree prune
git -C "$REPO" worktree add --quiet --detach "$WORK" FETCH_HEAD
cd "$WORK"
bun install --frozen-lockfile --silent

# --- 3. Generate. File tools only: no shell, no network, no MCP, no user hooks,
#        and no session persistence (this run must not become its own material).
today="$(date +%Y-%m-%d)"
existing="$(grep -h -m1 '^title:' src/content/blog/en/*.md | sed -e 's/^title: *//' -e 's/^/- /')"
prompt="$(<"$SCRIPT_DIR/prompt.md")"
prompt="${prompt//'{{DATE}}'/$today}"
prompt="${prompt//'{{MONTH}}'/${today:0:7}}"
prompt="${prompt//'{{EXISTING}}'/$existing}"

model_args=()
[[ -n "${AUTOBLOG_MODEL:-}" ]] && model_args=(--model "$AUTOBLOG_MODEL")
log "generating post from digest ($(wc -c <"$DIGEST") bytes)"
timeout 30m claude -p "$prompt" \
  --setting-sources project \
  --strict-mcp-config \
  --disable-slash-commands \
  --no-session-persistence \
  --tools "Read,Write,Edit,Glob,Grep" \
  --permission-mode acceptEdits \
  "${model_args[@]}" <"$DIGEST" >"$STATE_DIR/last-output.txt" || die "claude run failed, see $STATE_DIR/last-output.txt"
log "claude: $(tail -n 1 "$STATE_DIR/last-output.txt")"

# --- 4. The only acceptable change is one new post file per language, same filename.
mapfile -t changed < <(git status --porcelain --untracked-files=all)
if [[ "${#changed[@]}" -eq 0 ]]; then
  log "no post written for this window"
  [[ "$DRY_RUN" == "1" ]] || jq -n --arg t "$now" '{lastRun: $t}' >"$STATE_FILE"
  exit 0
fi

reject() {
  local dir
  dir="$STATE_DIR/rejected/$(date +%Y%m%dT%H%M%S)"
  mkdir -p "$dir"
  git status --porcelain --untracked-files=all | sed 's/^...//' | while read -r f; do
    [[ -f "$f" ]] && cp --parents "$f" "$dir/"
  done
  die "$1 (draft kept in $dir, material is retried next run)"
}

[[ "${#changed[@]}" -eq 2 ]] || reject "expected exactly 2 new files, got ${#changed[@]}"
en_file="" de_file=""
for entry in "${changed[@]}"; do
  [[ "${entry:0:2}" == "??" ]] || reject "existing file was modified: ${entry:3}"
  case "${entry:3}" in
    src/content/blog/en/*.md) en_file="${entry:3}" ;;
    src/content/blog/de/*.md) de_file="${entry:3}" ;;
    *) reject "file outside the blog content folders: ${entry:3}" ;;
  esac
done
[[ -n "$en_file" && -n "$de_file" ]] || reject "post must exist in both languages"
[[ "$(basename "$en_file")" == "$(basename "$de_file")" ]] || reject "EN and DE filenames differ"

# --- 5. Publish gate.
bun "$SCRIPT_DIR/scan.ts" "$en_file" "$de_file" || reject "secret/privacy scan failed"
bunx astro check >/dev/null || reject "astro check failed"
bun run build >/dev/null || reject "build failed"

if [[ "$DRY_RUN" == "1" ]]; then
  log "dry run passed all gates, drafts: $WORK/$en_file and $WORK/$de_file"
  exit 0
fi

# --- 6. PR, then merge once CI is green.
name="$(basename "$en_file" .md)"
title="$(grep -m1 '^title:' "$en_file" | sed -e 's/^title: *//' -e 's/^"//' -e 's/"$//')"
branch="auto-post/$name"
git checkout --quiet -b "$branch"
git add "$en_file" "$de_file"
git commit --quiet -m "feat(post): $title" -m "Generated from Claude Code sessions by scripts/auto-blog."
git_remote push --quiet "$REMOTE" "$branch"
pr_url="$(gh pr create --repo "$SLUG" --base main --head "$branch" --title "post: $title" \
  --body "Automated post from Claude Code sessions (\`scripts/auto-blog\`). Passed secret scan, \`astro check\` and build locally. Merges automatically once CI is green.")"
log "opened $pr_url"
# The material is spent once the PR exists, even if the merge needs a retry.
jq -n --arg t "$now" '{lastRun: $t}' >"$STATE_FILE"
git -C "$REPO" worktree remove --force "$WORK"
git -C "$REPO" branch -D "$branch" >/dev/null 2>&1 || true

merge_when_green "${pr_url##*/}" || die "PR left open for you: $pr_url"
