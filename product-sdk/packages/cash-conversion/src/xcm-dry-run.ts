// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Readers for what a dry run reports, shared by every program that runs on both chains: the
 * origins a dry run is asked from, the program a chain forwards to a sibling, why a run did not
 * complete, what it traps, and what it credits to an account.
 */
import { AccountId } from "polkadot-api";

/** A signed origin for `DryRunApi.dry_run_call`. */
export const signedOrigin = (from: string) => ({
    type: "system",
    value: { type: "Signed", value: from },
});

/** A sibling parachain as the receiving chain sees it: the origin of a forwarded program. */
export const siblingOrigin = (paraId: number) => ({
    type: "V5",
    value: {
        parents: 1,
        interior: { type: "X1", value: { type: "Parachain", value: paraId } },
    },
});

/** The program a dry run forwards to the sibling `paraId`, or null when nothing goes there. */
export function forwardedTo(effects: unknown, paraId: number): unknown | null {
    const forwarded = (effects as { forwarded_xcms?: Array<[unknown, unknown[]]> }).forwarded_xcms;
    const match = forwarded?.find(([dest]) => {
        const loc = (
            dest as { value?: { parents?: number; interior?: { value?: { value?: number } } } }
        ).value;
        return loc?.parents === 1 && loc?.interior?.value?.value === paraId;
    });
    return match?.[1]?.[0] ?? null;
}

type ExecutionOutcome = {
    type: string;
    value?: { error?: { type?: string; error?: { type?: string } } };
};

/**
 * The XcmError's name an execution result that did not complete reports. `Incomplete` carries
 * it under the failing instruction's index, or directly on a runtime that reports no index;
 * `Error` carries it directly. The outcome's own type stands in when none names one.
 */
export function xcmErrorName(executionResult: unknown): string {
    const { type, value } = executionResult as ExecutionOutcome;
    if (type === "Incomplete") return value?.error?.error?.type ?? value?.error?.type ?? type;
    if (type === "Error") return value?.error?.type ?? type;
    return type;
}

/**
 * The fungible total the PolkadotXcm.AssetsTrapped events of a dry run report. The total runs
 * across assets, so it is an amount only when a single asset is trapped.
 */
export function trappedIn(events: readonly unknown[]): bigint {
    let total = 0n;
    for (const event of events) {
        const e = event as {
            type?: string;
            value?: { type?: string; value?: { assets?: unknown } };
        };
        if (e.type !== "PolkadotXcm" || e.value?.type !== "AssetsTrapped") continue;
        const assets = (e.value.value?.assets as { value?: unknown })?.value;
        for (const asset of Array.isArray(assets) ? assets : []) {
            const fun = (asset as { fun?: { type?: string; value?: bigint } }).fun;
            if (fun?.type === "Fungible") total += BigInt(fun.value ?? 0n);
        }
    }
    return total;
}

const toHex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** True when the SS58 `who` names the public key `hex`, whatever prefix the chain prints. */
const isAccount = (who: string, hex: string): boolean =>
    `0x${toHex(AccountId().enc(who))}` === hex.toLowerCase();

/**
 * What a dry run credited to the account `beneficiaryHex`: the fungible asset's Deposited
 * events for `asset`, only those of `assetId` when one is named, the native's Deposit events
 * for `native`. An XCM deposit emits these on a runtime built from polkadot-sdk stable2603 or
 * later; an earlier one emits Issued and Minted, which count as nothing here. Of the asset
 * pallets only `Assets` is read, so a credit in `ForeignAssets` counts as nothing either.
 */
export function creditedTo(
    events: readonly unknown[],
    beneficiaryHex: string,
    kind: "asset" | "native",
    assetId?: number,
): bigint {
    const [pallet, name] = kind === "asset" ? ["Assets", "Deposited"] : ["Balances", "Deposit"];
    let total = 0n;
    for (const event of events) {
        const e = event as {
            type?: string;
            value?: {
                type?: string;
                value?: { asset_id?: unknown; who?: string; amount?: bigint };
            };
        };
        if (e.type !== pallet || e.value?.type !== name) continue;
        const { asset_id, who, amount } = e.value.value ?? {};
        if (assetId !== undefined && asset_id !== assetId) continue;
        if (who !== undefined && amount !== undefined && isAccount(who, beneficiaryHex)) {
            total += BigInt(amount);
        }
    }
    return total;
}
