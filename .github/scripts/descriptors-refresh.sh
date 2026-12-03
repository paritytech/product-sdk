#!/usr/bin/env bash
# Rebuilds the bindings after descriptors-probe.sh, adds a patch changeset and
# writes the refresh PR body to $2, from the probe report in $1. A failed build
# goes into the body instead of failing the script, so the PR still opens and
# its CI shows the break. Run from product-sdk.
set -euo pipefail

report="$1"
body="$2"
run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
workflow_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/main/.github/workflows/product-sdk-descriptors-drift.yml"

pnpm exec biome format --write packages/descriptors/chains/*/.papi/polkadot-api.json
build_exit=0
(cd packages/descriptors && pnpm clean && pnpm build) || build_exit=$?
# papi generate adds a `dependencies` entry to each chain's package.json, and a
# failed build leaves it there.
git checkout -- packages/descriptors/chains/*/package.json

drifted=$(jq -rs 'map(select(.status == "drift") | "`\(.chain)`") | join(", ")' "$report")
{
    echo "---"
    echo '"@parity/product-sdk-descriptors": patch'
    echo "---"
    echo
    echo "Re-pin the descriptors to the live runtime of $drifted."
} > "pending-changesets/descriptors-refresh-$(date -u +%Y-%m-%d)-$GITHUB_RUN_ID.md"

{
    echo "Re-pins the bundled descriptors to the live runtime of $drifted, from [this run]($run_url)."
    echo
    # Genesis changes first: the chain was reset, so code with its old genesis breaks.
    jq -rs '
        map(select(.status == "drift"))
        | sort_by(.kind != "genesis", .chain)[]
        | [.chain, .kind, .pinnedGenesis, .liveGenesis, .pinnedCodeHash, .liveCodeHash]
        | @tsv
    ' "$report" |
        while IFS=$'\t' read -r chain kind pinned_gen live_gen pinned_code live_code; do
            if [[ "$kind" == codeHash ]]; then
                echo "- \`$chain\` runs a new runtime, codeHash \`$live_code\` (was \`$pinned_code\`)."
                continue
            fi
            hardcoded=$(git grep -l --full-name -F "$pinned_gen" -- ':(top)' \
                ':(top,exclude)product-sdk/packages/descriptors' \
                ':(top,exclude)product-sdk/pending-changesets' \
                ':(top,exclude,glob)**/CHANGELOG.md') || [[ $? == 1 ]]
            if [[ -n "$hardcoded" ]]; then
                echo "- \`$chain\` was reset to genesis \`$live_gen\` (was \`$pinned_gen\`), and these files still hardcode the old one: $(jq -Rrn '[inputs | "`\(.)`"] | join(", ")' <<< "$hardcoded")."
            else
                echo "- \`$chain\` was reset to genesis \`$live_gen\` (was \`$pinned_gen\`)."
            fi
        done
    jq -r '
        select(.status == "unreachable")
        | "- `\(.chain)` is not re-pinned because "
            + (if .reason == "timeout" then "its RPC timed out after 60s." else "`papi update` failed with exit \(.probeExit)." end)
    ' "$report"
    if [[ "$build_exit" != 0 ]]; then
        echo "- The regenerated bindings fail to build ([log]($run_url)), so this runtime change needs code changes pushed to this branch."
    fi
    echo "- CI runs \`E2E Tests\` on this PR, but it isn't a required check, so confirm that \`E2E Tests\` and \`product-sdk: Build\`, including its Typecheck step, are green before merging."
    echo "- When one of them is red, push the consumer fix to this branch, since drift can hide a break such as a renamed pallet."
    echo "- The changeset is a patch, so bump it to minor, with \`@parity/product-sdk\` as minor too, if a runtime added pallets or changed a decode shape."
    echo "- Scheduled runs of [the drift workflow]($workflow_url) leave this branch alone while this PR is open."
    echo "- Running that workflow by hand rebuilds this branch from \`main\` and drops anything pushed to it."
} > "$body"

if [[ "$build_exit" != 0 ]]; then
    echo "::warning::pnpm build of the regenerated bindings failed with exit $build_exit, and the PR body reports it."
fi
