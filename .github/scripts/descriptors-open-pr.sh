#!/usr/bin/env bash
# Commits the refresh to $BRANCH, force-pushes it and opens its PR with the body
# in $1, or rewrites the open one. Run from product-sdk.
set -euo pipefail

body="$1"
title="chore(descriptors): re-pin drifting chains to live runtimes"

open=$(gh pr list --head "$BRANCH" --state open --json url,isCrossRepository \
    --jq 'map(select(.isCrossRepository | not)) | .[0].url // empty')

git config user.name "product-sdk-release-bot[bot]"
git config user.email "${APP_ID}+product-sdk-release-bot[bot]@users.noreply.github.com"
git switch -C "$BRANCH"
git add -A packages/descriptors pending-changesets
git commit -m "$title"
git push --force "https://x-access-token:${GH_TOKEN}@${GITHUB_SERVER_URL#https://}/${GITHUB_REPOSITORY}.git" "HEAD:refs/heads/$BRANCH"

if [[ -n "$open" ]]; then
    gh pr edit "$open" --title "$title" --body-file "$body"
    echo "Rebuilt $open"
else
    gh pr create --base main --head "$BRANCH" --title "$title" --body-file "$body"
fi
