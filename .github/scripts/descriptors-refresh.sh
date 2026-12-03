#!/usr/bin/env bash
# Rebuilds the bindings after descriptors-probe.sh, adds a patch changeset and
# writes the refresh PR body to $2, from the probe report in $1. A failed build
# goes into the body instead of failing the script, so the PR still opens and
# its CI shows the break. Run from product-sdk.
set -euo pipefail

report="$1"
body="$2"
run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
checklist_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/main/product-sdk/packages/descriptors/README.md#before-merging-a-refresh-pr"

pnpm exec biome format --write packages/descriptors/chains/*/.papi/polkadot-api.json
build_exit=0
(cd packages/descriptors && pnpm clean && pnpm build) || build_exit=$?
# papi generate adds a `dependencies` entry to each chain's package.json, and a
# failed build leaves it there.
git checkout -- packages/descriptors/chains/*/package.json

drift_chains=$(jq -rs 'map(select(.chain and .status == "drift") | "`\(.chain)`") | join(", ")' "$report")
stack_names=$(jq -rs 'map(select(.stack and .status == "drift") | "`\(.stack)`") | join(", ")' "$report")
{
    echo "---"
    echo '"@parity/product-sdk-descriptors": patch'
    echo "---"
    echo
    if [[ -n "$drift_chains" ]]; then
        echo "Re-pin the descriptors to the live runtime of $drift_chains."
    fi
    if [[ -n "$stack_names" ]]; then
        echo "Refresh the stack copies of $stack_names from their links."
    fi
} > "pending-changesets/descriptors-refresh-$(date -u +%Y-%m-%d)-$GITHUB_RUN_ID.md"

{
    echo "Brings the bundled descriptors in line with the live networks, from [this run]($run_url)."
    echo
    # Genesis changes first: the chain was reset, so code with its old genesis breaks.
    jq -rs '
        map(select(.chain and .status == "drift"))
        | sort_by(.kind != "genesis", .chain)[]
        | [.chain, .kind, .pinnedGenesis, .liveGenesis, .pinnedCodeHash, .liveCodeHash]
        | @tsv
    ' "$report" |
        while IFS=$'\t' read -r chain kind pinned_gen live_gen pinned_code live_code; do
            if [[ "$kind" == codeHash ]]; then
                echo "- \`$chain\` runs a new runtime, codeHash \`$live_code\` (was \`$pinned_code\`)."
                continue
            fi
            stale_files=$(git grep -l --full-name -F "$pinned_gen" -- ':(top)' \
                ':(top,exclude)product-sdk/packages/descriptors' \
                ':(top,exclude)product-sdk/pending-changesets' \
                ':(top,exclude,glob)**/CHANGELOG.md') || [[ $? == 1 ]]
            line="- \`$chain\` was reset to genesis \`$live_gen\` (was \`$pinned_gen\`)"
            if [[ -n "$stale_files" ]]; then
                line+=", and these files still hardcode the old one: $(jq -Rrn '[inputs | "`\(.)`"] | join(", ")' <<< "$stale_files")"
            fi
            echo "$line."
        done
    jq -r '
        select(.stack and .status == "drift")
        | "- The `\(.stack)` stack copy moves from \(.pinned) to \(.live)."
    ' "$report"
    jq -r '
        select(.status == "unreachable")
        | if .stack then "- The `\(.stack)` stack copy is not refreshed because `trinity-stack update` failed with exit \(.probeExit)."
          else "- `\(.chain)` is not re-pinned because "
            + (if .reason == "timeout" then "its RPC timed out after 60s." else "`papi update` failed with exit \(.probeExit)." end)
          end
    ' "$report"
    if [[ "$build_exit" != 0 ]]; then
        echo "- The regenerated bindings fail to build ([log]($run_url)); when the log shows a chain pinned to another genesis than its stack copy, the two didn't move together, so run the workflow by hand once both have moved. Otherwise push the code changes the runtime needs to this branch."
    fi
    echo "- Before merging, go through the [refresh PR checklist]($checklist_url) in the descriptors README."
} > "$body"

if [[ "$build_exit" != 0 ]]; then
    echo "::warning::pnpm build of the regenerated bindings failed with exit $build_exit, and the PR body reports it."
fi
