#!/usr/bin/env bash
# Rebuilds the bindings after descriptors-probe.sh, adds a changeset and writes
# the refresh PR body to $2, from the probe report in $1. The changeset is minor
# when a re-pinned chain's API changed against `main`, patch otherwise. A failed
# build goes into the body instead of failing the script, so the PR still opens
# and its CI shows the break. Run from product-sdk.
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

# One JSON line per re-pinned chain, from its metadata on `main` and the one the
# probe wrote, a reset chain included.
api_report=$(mktemp)
main_metadata=$(mktemp)
jq -r 'select(.chain and .status == "drift") | .chain' "$report" |
    while read -r chain; do
        chain_dir="packages/descriptors/chains/$chain"
        metadata="$chain_dir/$(jq -r '.entries[].metadata' "$chain_dir/.papi/polkadot-api.json")"
        git show "HEAD:./$metadata" > "$main_metadata"
        node packages/descriptors/scripts/compare-metadata.mjs "$main_metadata" "$metadata" |
            jq -c --arg chain "$chain" '. + {chain: $chain}'
    done > "$api_report"
level=$(jq -rs 'if any(.[]; .added + .removed + .changed > 0) then "minor" else "patch" end' "$api_report")

drift_chains=$(jq -rs 'map(select(.chain and .status == "drift") | "`\(.chain)`") | join(", ")' "$report")
stack_names=$(jq -rs 'map(select(.stack and .status == "drift") | "`\(.stack)`") | join(", ")' "$report")
{
    echo "---"
    echo "\"@parity/product-sdk-descriptors\": $level"
    # RELEASES.md lists the umbrella at minor whenever a package it re-exports is.
    if [[ "$level" == minor ]]; then
        echo '"@parity/product-sdk": minor'
    fi
    echo "---"
    echo
    if [[ -n "$drift_chains" ]]; then
        echo "Re-pin the descriptors to the live runtime of $drift_chains."
    fi
    if [[ -n "$stack_names" ]]; then
        echo "Refresh the stack copies of $stack_names from their links."
    fi
} > ".changeset/descriptors-refresh-$(date -u +%Y-%m-%d)-$GITHUB_RUN_ID.md"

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
                ':(top,exclude)product-sdk/.changeset' \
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
    echo
    if [[ "$level" == minor ]]; then
        echo "The changeset is \`minor\` because these chains added, removed or changed storage items, calls, events, errors, constants, view functions or runtime APIs:"
        echo
        jq -r 'select(.added + .removed + .changed > 0)
            | "- `\(.chain)`: \(.added) added, \(.removed) removed, \(.changed) changed"' "$api_report"
    else
        echo "The changeset is \`patch\` because no re-pinned chain added, removed or changed a storage item, call, event, error, constant, view function or runtime API."
    fi
} > "$body"

if [[ "$build_exit" != 0 ]]; then
    echo "::warning::pnpm build of the regenerated bindings failed with exit $build_exit, and the PR body reports it."
fi
