#!/usr/bin/env bash
# Re-pins every chain under chains/ from its live RPC and writes one JSON line
# per chain to $1. A drifting chain is left with its rewritten config and .scale
# blob; every other chain is restored. Run from product-sdk/packages/descriptors.
set -euo pipefail

report="$1"
out="${GITHUB_OUTPUT:-/dev/stdout}"

entry() { jq -r --arg key "$key" --arg field "$1" '.entries[$key][$field]' "$cfg"; }

: > "$report"
for chain_dir in chains/*/; do
    chain=$(basename "$chain_dir")
    cfg="$chain_dir.papi/polkadot-api.json"
    key=$(jq -r '.entries | keys[0]' "$cfg")
    pinned_code=$(entry codeHash)
    pinned_gen=$(entry genesis)
    metadata=$(entry metadata)

    # From the chain directory, because papi resolves the config's metadata
    # path against the working directory. Exit 124 is the timeout.
    echo "::group::probe $chain ($key)"
    probe_exit=0
    (cd "$chain_dir" && timeout 60 npx papi update "$key" --config .papi/polkadot-api.json --skip-codegen) || probe_exit=$?
    echo "::endgroup::"

    status=unreachable
    live_code=""
    live_gen=""
    if [[ "$probe_exit" == 0 ]]; then
        live_code=$(entry codeHash)
        live_gen=$(entry genesis)
        status=clean
        if [[ "$pinned_code" != "$live_code" || "$pinned_gen" != "$live_gen" ]]; then
            status=drift
        fi
    fi
    if [[ "$status" != drift ]]; then
        (cd "$chain_dir" && git checkout -- .papi/polkadot-api.json "$metadata")
    fi

    jq -nc \
        --arg chain "$chain" --arg key "$key" \
        --arg pinnedCodeHash "$pinned_code" --arg liveCodeHash "$live_code" \
        --arg pinnedGenesis "$pinned_gen" --arg liveGenesis "$live_gen" \
        --arg status "$status" --argjson probeExit "$probe_exit" \
        '$ARGS.named' >> "$report"
done

jq -rs '
    "drift=\(map(select(.status == "drift")) | length)",
    "unreachable=\(map(select(.status == "unreachable")) | length)",
    "total=\(length)"
' "$report" >> "$out"

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    {
        echo "| Chain | Status | Pinned codeHash | Live codeHash |"
        echo "|---|---|---|---|"
        jq -r '
            def short: if . == "" then "n/a" else .[0:14] + "..." end;
            def detail:
                if .status == "unreachable" then
                    if .probeExit == 124 then "unreachable (timeout)" else "unreachable (exit \(.probeExit))" end
                elif .status == "clean" then "clean"
                elif .pinnedGenesis != .liveGenesis then "drift (genesis)"
                else "drift (codeHash)"
                end;
            "| \(.chain) | \(detail) | \(.pinnedCodeHash | short) | \(.liveCodeHash | short) |"
        ' "$report"
    } >> "$GITHUB_STEP_SUMMARY"
fi
