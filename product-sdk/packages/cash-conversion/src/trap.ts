// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * A trap on People, and how a run finds its own.
 *
 * pallet_xcm keys a trap by the claimer and the assets: the blake2_256 hash of the SCALE encoding
 * of the pair (Location, VersionedAssets), the assets in the latest XCM version. The funding
 * program names the account as the claimer, so a trap holds the CASH the conversion sent less
 * whatever fee People charged before the failure, and that charge is the one unknown: nothing on
 * some runtimes, a few units on others, never more than a whole program's. So the trap is found by
 * trying: the chain's AssetTraps map is read whole, and the keys for every amount within twice the
 * fee the dry run saw of the one sent, either side, are computed locally until one is in the map.
 * One or more counted under it means the CASH is there, and claim_assets signed by the account
 * takes it back. The map holds every unclaimed trap on People, whoever left it, so the read grows
 * with the chain and not with the account.
 *
 * The encoding comes from the chain's own codecs: the AssetsTrapped event carries the hash, the
 * origin and the assets in that order, so the pair's encoding is the event payload past the hash.
 * The event itself is the second way to find a trap, exact whatever was charged, but it is only in
 * the block it happened in, which a caller that was not running then never sees.
 */
import type { Result } from "@parity/result";
import { Blake2256 } from "@polkadot-api/substrate-bindings";
import type { HexString } from "polkadot-api";
import type { ReadOptions } from "./asset.js";
import { type CashConversionError, attempt } from "./errors.js";
import { claimer } from "./funding-program.js";
import type { ConversionNetwork } from "./stack.js";

/**
 * A trap holding the account's CASH on People: what it holds and the key AssetTraps counts it
 * under, which is what a claim must name.
 */
export interface Trap {
    amount: bigint;
    key: HexString;
}

/**
 * The People codecs a trap key is computed with: `getTypedCodecs` of People's descriptor
 * satisfies it. Only the AssetsTrapped event's encoder is used, so no chain is read.
 */
export interface PeopleCodecs {
    event: { PolkadotXcm: { AssetsTrapped: { enc(value: unknown): Uint8Array } } };
}

/** The People storage a trap is found in. */
export interface PeopleTrapReads {
    query: {
        PolkadotXcm: {
            AssetTraps: {
                getEntries(
                    options?: ReadOptions,
                ): Promise<ReadonlyArray<{ keyArgs: readonly [string]; value: number }>>;
            };
        };
        System: {
            Events: { getValue(options?: ReadOptions): Promise<ReadonlyArray<{ event: unknown }>> };
        };
    };
}

const ZERO_HASH = `0x${"00".repeat(32)}`;

const toHex = (bytes: Uint8Array): HexString =>
    `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** `amount` CASH as a trap holds it: keyed as People keys CASH, in the latest XCM version. */
export const trappedCash = (network: ConversionNetwork, amount: bigint) => ({
    type: "V5",
    value: [{ id: network.cash.locationOnPeople, fun: { type: "Fungible", value: amount } }],
});

/** The key People files a trap of `amount` CASH under when `claimerHex` is its claimer. */
export function trapKey(
    codecs: PeopleCodecs,
    network: ConversionNetwork,
    claimerHex: string,
    amount: bigint,
): HexString {
    const payload = codecs.event.PolkadotXcm.AssetsTrapped.enc({
        hash: ZERO_HASH,
        origin: claimer(claimerHex, network),
        assets: trappedCash(network, amount),
    });
    return toHex(Blake2256(payload.subarray(32)));
}

type EventJunction = { type: string; value?: { type?: string; value?: { id?: unknown } } };

/** Whether `origin`, as an event carries it, is `claimerHex` as its own signed origin. */
function namesClaimer(origin: unknown, claimerHex: string): boolean {
    const location = origin as { parents?: number; interior?: EventJunction };
    if (location.parents !== 0 || location.interior?.type !== "X1") return false;
    const junction = location.interior.value;
    if (junction?.type !== "AccountId32") return false;
    const id = junction.value?.id;
    return typeof id === "string" && id.toLowerCase() === claimerHex.toLowerCase();
}

/** The amount of the one fungible asset a trap event names, if it is one. */
function trappedAmountOf(assets: unknown): bigint | null {
    const list = (assets as { value?: Array<{ fun?: { type?: string; value?: bigint } }> }).value;
    const first = Array.isArray(list) && list.length === 1 ? list[0] : undefined;
    return first?.fun?.type === "Fungible" ? BigInt(first.fun.value ?? 0n) : null;
}

/**
 * The most amounts a scan tries, both sides together: a bound on the scan's time, whatever the
 * fee came to.
 */
export const TRAP_SCAN_MAX = 50_000n;
/** Amounts tried beyond twice the fee, for a charge that moved a little since the dry run. */
const TRAP_SCAN_SLACK = 100n;

/**
 * How far from the amount sent a scan looks, each way: twice the fee People's dry run charged,
 * since a failing program is charged at most what a whole one is, plus a little slack; never past
 * half of TRAP_SCAN_MAX. Without a dry-run figure, the slack alone.
 */
export function trapScanSpan(peopleFee: bigint | null): bigint {
    const span = 2n * (peopleFee ?? 0n) + TRAP_SCAN_SLACK;
    const most = TRAP_SCAN_MAX / 2n;
    return span < most ? span : most;
}

/**
 * The trap holding the CASH sent for `claimerHex`, read from People at its finalized block: the
 * entry whose key one of the amounts within `span` of `sent` gives, or the AssetsTrapped event of
 * that block naming the claimer. The scan looks above `sent` as well as below: while the figure is
 * still the dry run's, the pool may have filled more or less than it saw. Null when neither shows
 * one.
 *
 * Every call reads the whole AssetTraps map, every unclaimed trap on People, and none of it is
 * skipped: a partial read would answer null for an account that has a trap.
 */
export function findTrap(args: {
    chain: { individuality: PeopleTrapReads };
    codecs: PeopleCodecs;
    network: ConversionNetwork;
    claimerHex: string;
    sent: bigint;
    /**
     * How far from `sent` the scan looks, each way, in CASH's base units. Twice the fee People's
     * dry run charged, plus a little, covers a failing program, which is charged at most what a
     * whole one is. A span past 25,000 is cut to it.
     */
    span: bigint;
}): Promise<Result<Trap | null, CashConversionError>> {
    return attempt(async () => {
        const people = args.chain.individuality;
        // Read at the finalized block, as the arrival is: a trap ends the conversion for good, and
        // a trap seen in a best block the chain then replaces would end it for nothing.
        const entries = await people.query.PolkadotXcm.AssetTraps.getEntries({
            at: "finalized",
        });
        const counted = new Set(
            entries
                .filter((entry) => entry.value > 0)
                .map((entry) => entry.keyArgs[0].toLowerCase()),
        );
        if (counted.size > 0) {
            const most = TRAP_SCAN_MAX / 2n;
            const reach = args.span < most ? args.span : most;
            const floor = args.sent - reach > 1n ? args.sent - reach : 1n;
            for (let amount = args.sent + reach; amount >= floor; amount -= 1n) {
                const key = trapKey(args.codecs, args.network, args.claimerHex, amount);
                if (counted.has(key.toLowerCase())) return { amount, key };
            }
        }
        const events = await people.query.System.Events.getValue({ at: "finalized" });
        for (const record of events) {
            const event = record.event as { type: string; value: { type: string; value: unknown } };
            if (event.type !== "PolkadotXcm" || event.value.type !== "AssetsTrapped") continue;
            const { hash, origin, assets } = event.value.value as {
                hash: HexString;
                origin: unknown;
                assets: unknown;
            };
            if (!namesClaimer(origin, args.claimerHex)) continue;
            const amount = trappedAmountOf(assets);
            if (amount !== null) return { amount, key: hash };
        }
        return null;
    });
}
