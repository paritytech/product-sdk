#!/usr/bin/env bash
# Re-pins every chain under chains/ from its live RPC, refreshes every stack copy
# under .trinity/ from its link, and writes one JSON line per chain and stack to
# $1. A drifting chain is left with its rewritten config and .scale blob; every
# other chain is restored. Run from product-sdk/packages/descriptors.
set -euo pipefail

report="$1"
out="${GITHUB_OUTPUT:-/dev/stdout}"
summary="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

entry() { jq -r --arg key "$key" --arg field "$1" '.entries[$key][$field]' "$cfg"; }
version() { jq -r '.payload | @base64d | fromjson | "sequence \(.sequence)"' "$1"; }

: > "$report"
for chain_dir in chains/*/; do
    chain=$(basename "$chain_dir")
    cfg="$chain_dir.papi/polkadot-api.json"
    key=$(jq -r '.entries | keys[0]' "$cfg")
    pinned_code=$(entry codeHash)
    pinned_gen=$(entry genesis)
    metadata=$(entry metadata)

    # From the chain directory, because papi resolves the config's metadata
    # path against the working directory.
    echo "::group::probe $chain ($key)"
    probe_exit=0
    (cd "$chain_dir" && timeout 60 npx papi update "$key" --config .papi/polkadot-api.json --skip-codegen) || probe_exit=$?
    echo "::endgroup::"

    kind=""
    reason=""
    live_code=""
    live_gen=""
    if [[ "$probe_exit" == 124 ]]; then
        status=unreachable reason=timeout
    elif [[ "$probe_exit" != 0 ]]; then
        status=unreachable reason=failed
    else
        live_code=$(entry codeHash)
        live_gen=$(entry genesis)
        status=clean
        if [[ "$pinned_gen" != "$live_gen" ]]; then
            status=drift kind=genesis
        elif [[ "$pinned_code" != "$live_code" ]]; then
            status=drift kind=codeHash
        fi
    fi
    if [[ "$status" != drift ]]; then
        (cd "$chain_dir" && git checkout -- .papi/polkadot-api.json "$metadata")
    fi

    jq -nc \
        --arg chain "$chain" \
        --arg pinnedCodeHash "$pinned_code" --arg liveCodeHash "$live_code" \
        --arg pinnedGenesis "$pinned_gen" --arg liveGenesis "$live_gen" \
        --arg status "$status" --arg kind "$kind" --arg reason "$reason" \
        --argjson probeExit "$probe_exit" \
        '$ARGS.named' >> "$report"
done

# `trinity-stack update` exits 0 when the copy is current, 2 when it wrote a newer
# one and 1 when the stack failed, which leaves the copy as it was.
if [[ -f .trinity/stacks.json ]]; then
    for stack in $(jq -r 'keys[]' .trinity/stacks.json); do
        copy=".trinity/$stack.json"
        pinned=$(version "$copy")
        echo "::group::stack $stack"
        update_exit=0
        pnpm run --if-present stacks:update "$stack" || update_exit=$?
        echo "::endgroup::"
        case "$update_exit" in
            0) status=clean kind="" reason="" ;;
            2) status=drift kind=stack reason="" ;;
            *) status=unreachable kind="" reason=failed ;;
        esac
        jq -nc \
            --arg stack "$stack" --arg pinned "$pinned" --arg live "$(version "$copy")" \
            --arg status "$status" --arg kind "$kind" --arg reason "$reason" \
            --argjson probeExit "$update_exit" \
            '$ARGS.named' >> "$report"
    done
fi

jq -rs '
    "drift=\(map(select(.status == "drift")) | length)",
    "unreachable=\(map(select(.status == "unreachable")) | length)",
    "total=\(length)"
' "$report" >> "$out"

{
    echo "| Chain or stack | Status | Pinned | Live |"
    echo "|---|---|---|---|"
    jq -r '
        def short: if . == "" then "n/a" else .[0:14] + "..." end;
        def detail:
            if .kind == "stack" then "changed"
            elif .kind != "" then "drift (\(.kind))"
            elif .reason == "timeout" then "unreachable (timeout)"
            elif .reason == "failed" then "unreachable (exit \(.probeExit))"
            else .status
            end;
        if .stack then "| \(.stack) stack | \(detail) | \(.pinned) | \(.live) |"
        else "| \(.chain) | \(detail) | \(.pinnedCodeHash | short) | \(.liveCodeHash | short) |"
        end
    ' "$report"
} >> "$summary"
