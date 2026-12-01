#!/usr/bin/env bash
set -euo pipefail

source_dir=${LINKQ_SOURCE_DIR:-/srv/linkq}
state_dir=${STATE_DIRECTORY:?Run through linkq-insights-sync.service}
remote_repo=https://github.com/praveenthan45/LinkQ-Consulting-Website.git
content_paths=(src/content/dailyInsights.json public/images/daily-insights)

if [[ ! ${VITE_SITE_URL:-} =~ ^https://[^/?#]+$ ]]; then
  echo 'Set VITE_SITE_URL to the production HTTPS origin in /etc/linkq/insights-sync.' >&2
  exit 1
fi

export GIT_TERMINAL_PROMPT=0
git_cache="$state_dir/upstream.git"
if [[ ! -f "$git_cache/HEAD" ]]; then
  git init --bare --quiet "$git_cache"
fi

git -C "$git_cache" fetch --quiet --no-tags --depth=1 "$remote_repo" refs/heads/main
upstream=$(git -C "$git_cache" rev-parse FETCH_HEAD)
base_git=(git -c "safe.directory=$source_dir" -C "$source_dir")
base=$("${base_git[@]}" rev-parse HEAD)
content=$(git -C "$git_cache" rev-parse "${content_paths[@]/#/$upstream:}")
revision=$(printf '%s\n' "$base" "$content" "$VITE_SITE_URL" | git hash-object --stdin)
release="$state_dir/release-$revision"
previous=$(readlink "$state_dir/current" || true)
if [[ "$previous" == "$release" && -f "$release/insights/index.html" ]]; then
  echo 'The published Insights are already live in the current release.'
  exit 0
fi

build_dir=$(mktemp -d "$state_dir/build.XXXXXXXX")
trap 'rm -rf -- "$build_dir"' EXIT

if [[ ! -d "$release" ]]; then
  "${base_git[@]}" archive "$base" | tar -x -C "$build_dir"
  git -C "$git_cache" archive "$upstream" -- "${content_paths[@]}" | tar -x -C "$build_dir"
  (
    cd "$build_dir"
    npm ci --include=dev --no-audit --no-fund
    npm run db:generate
    npm run build
    npm run check:build
  )
  mv -T -- "$build_dir/dist" "$release"
fi

ln -s -- "$release" "$build_dir/current"
mv -Tf -- "$build_dir/current" "$state_dir/current"
echo "Published verified static Insights from $upstream."

# Retain the previous release for rollback.
for stale in "$state_dir"/release-*; do
  [[ -d "$stale" && "$stale" != "$release" && "$stale" != "$previous" ]] || continue
  rm -rf -- "$stale"
done
