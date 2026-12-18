// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Locations round-trip to pallet-assets ids, and the facts about an asset come from the pallet
// its location names: pallet-assets for a local id, pallet-foreign-assets for anything else.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import {
    type AssetHubAssetReads,
    type AssetHubFeeQuotes,
    type Location,
    NATIVE,
    assetHubLocal,
    canConvert,
    isNative,
    localAssetId,
    priceNativeFeeIn,
    readAssetFacts,
    sameLocation,
} from "./asset.js";
import { CashConversionError } from "./errors.js";

const USDT = assetHubLocal(1984);

/** KSM as Polkadot Asset Hub keys it: a foreign asset, which no u32 id can name. */
const KSM: Location = {
    parents: 2,
    interior: {
        type: "X1",
        value: { type: "GlobalConsensus", value: { type: "Kusama", value: undefined } },
    },
};

type Entry = { symbol: string; decimals: number; minBalance: bigint; sufficient: boolean };

/** An Asset Hub holding the given assets and pools, recording which pallet each read went to. */
function fakeAssetHub(opts: {
    local?: Record<number, Entry>;
    foreign?: Array<[Location, Entry]>;
    pools?: Location[];
    quote?: bigint | (() => Promise<bigint | undefined>);
}) {
    const reads: string[] = [];
    const readAt: unknown[] = [];
    const details = (entry: Entry | undefined) =>
        entry && { min_balance: entry.minBalance, is_sufficient: entry.sufficient };
    const metadata = (entry: Entry | undefined) => ({
        symbol: new TextEncoder().encode(entry?.symbol ?? ""),
        decimals: entry?.decimals ?? 0,
    });
    const quotes: unknown[][] = [];
    const foreign = (location: Location) =>
        opts.foreign?.find(
            ([key]) => JSON.stringify(key, bigints) === JSON.stringify(location, bigints),
        )?.[1];
    const api: AssetHubAssetReads & AssetHubFeeQuotes = {
        query: {
            Assets: {
                Asset: {
                    getValue: async (id, options) => {
                        reads.push(`Assets.Asset(${id})`);
                        readAt.push(options);
                        return details(opts.local?.[id]);
                    },
                },
                Metadata: {
                    getValue: async (id, options) => {
                        readAt.push(options);
                        return metadata(opts.local?.[id]);
                    },
                },
            },
            ForeignAssets: {
                Asset: {
                    getValue: async (location, options) => {
                        reads.push(`ForeignAssets.Asset(${JSON.stringify(location, bigints)})`);
                        readAt.push(options);
                        return details(foreign(location));
                    },
                },
                Metadata: {
                    getValue: async (location, options) => {
                        readAt.push(options);
                        return metadata(foreign(location));
                    },
                },
            },
            AssetConversion: {
                Pools: {
                    getValue: async ([first, second], options) => {
                        readAt.push(options);
                        expect(first).toStrictEqual(NATIVE);
                        const pooled = opts.pools?.some(
                            (pool) =>
                                JSON.stringify(pool, bigints) === JSON.stringify(second, bigints),
                        );
                        return pooled ? 1 : undefined;
                    },
                },
            },
        },
        apis: {
            AssetConversionApi: {
                quote_price_tokens_for_exact_tokens: async (...args) => {
                    quotes.push(args);
                    return typeof opts.quote === "function" ? opts.quote() : opts.quote;
                },
            },
        },
    };
    return { chain: { assetHub: api }, reads, readAt, quotes };
}

const bigints = (_: string, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value;

describe("locations", () => {
    it("names a pallet-assets asset by its id and reads the id back", () => {
        expect(USDT).toStrictEqual({
            parents: 0,
            interior: {
                type: "X2",
                value: [
                    { type: "PalletInstance", value: 50 },
                    { type: "GeneralIndex", value: 1984n },
                ],
            },
        });
        expect(localAssetId(USDT)).toBe(1984);
    });

    it("reads no id off a location that is not a local pallet-assets asset", () => {
        expect(localAssetId(NATIVE)).toBeUndefined();
        expect(localAssetId(KSM)).toBeUndefined();
        expect(localAssetId({ ...USDT, parents: 1 })).toBeUndefined();
        const otherPallet: Location = {
            parents: 0,
            interior: {
                type: "X2",
                value: [
                    { type: "PalletInstance", value: 53 },
                    { type: "GeneralIndex", value: 1984n },
                ],
            },
        };
        expect(localAssetId(otherPallet)).toBeUndefined();
        expect(localAssetId(assetHubLocal(Number.MAX_SAFE_INTEGER))).toBeUndefined();
    });

    it("knows the native from everything else", () => {
        expect(isNative(NATIVE)).toBe(true);
        expect(isNative(USDT)).toBe(false);
        expect(isNative(KSM)).toBe(false);
    });

    it("compares locations by their data, so one decoded from chain matches one written here", () => {
        expect(sameLocation(USDT, assetHubLocal(1984))).toBe(true);
        expect(sameLocation(USDT, assetHubLocal(1337))).toBe(false);
        expect(sameLocation(NATIVE, { parents: 1, interior: { type: "Here" } as never })).toBe(
            true,
        );
        expect(sameLocation(NATIVE, { ...NATIVE, parents: 0 })).toBe(false);
        expect(sameLocation(KSM, { ...KSM })).toBe(true);
        const byGenesis = (hash: string): Location => ({
            parents: 2,
            interior: {
                type: "X1",
                value: { type: "GlobalConsensus", value: { type: "ByGenesis", value: hash } },
            },
        });
        expect(
            sameLocation(byGenesis(`0x${"AB".repeat(32)}`), byGenesis(`0x${"ab".repeat(32)}`)),
        ).toBe(true);
        expect(
            sameLocation(byGenesis(`0x${"ab".repeat(32)}`), byGenesis(`0x${"cd".repeat(32)}`)),
        ).toBe(false);
    });
});

describe("readAssetFacts", () => {
    const usdt: Entry = { symbol: "USDT", decimals: 6, minBalance: 10_000n, sufficient: true };
    const ksm: Entry = {
        symbol: "KSM",
        decimals: 12,
        minBalance: 1_000_000_000n,
        sufficient: true,
    };

    it("reads a local asset from pallet-assets by id, with its pool", async () => {
        const { chain, reads } = fakeAssetHub({ local: { 1984: usdt }, pools: [USDT] });
        const facts = unwrapOk(await readAssetFacts(chain, USDT));
        expect(facts).toStrictEqual({
            symbol: "USDT",
            decimals: 6,
            minBalance: 10_000n,
            sufficient: true,
            hasNativePool: true,
        });
        expect(canConvert(facts)).toBe(true);
        expect(reads).toStrictEqual(["Assets.Asset(1984)"]);
    });

    it("reads the best block when told nothing, and the block it is told to, on all three reads", async () => {
        const best = fakeAssetHub({ local: { 1984: usdt } });
        await readAssetFacts(best.chain, USDT, {});
        expect(best.readAt).toStrictEqual([{ at: "best" }, { at: "best" }, { at: "best" }]);
        const finalized = fakeAssetHub({ foreign: [[KSM, ksm]] });
        await readAssetFacts(finalized.chain, KSM, { at: "finalized" });
        expect(finalized.readAt).toStrictEqual([
            { at: "finalized" },
            { at: "finalized" },
            { at: "finalized" },
        ]);
    });

    it("reads a foreign asset from pallet-foreign-assets by location", async () => {
        const { chain, reads } = fakeAssetHub({ foreign: [[KSM, ksm]], pools: [KSM] });
        expect(unwrapOk(await readAssetFacts(chain, KSM))).toStrictEqual({
            symbol: "KSM",
            decimals: 12,
            minBalance: 1_000_000_000n,
            sufficient: true,
            hasNativePool: true,
        });
        expect(reads).toStrictEqual([`ForeignAssets.Asset(${JSON.stringify(KSM, bigints)})`]);
    });

    it("cannot convert an asset without a pool, or one an empty account cannot hold", async () => {
        const unpooled = fakeAssetHub({ local: { 1984: usdt } });
        expect(canConvert(unwrapOk(await readAssetFacts(unpooled.chain, USDT)))).toBe(false);
        const insufficient = fakeAssetHub({
            local: { 1984: { ...usdt, sufficient: false } },
            pools: [USDT],
        });
        expect(canConvert(unwrapOk(await readAssetFacts(insufficient.chain, USDT)))).toBe(false);
    });

    it("refuses the native, which has no pallet-assets facts", async () => {
        const { chain, reads } = fakeAssetHub({});
        const error = unwrapErr(await readAssetFacts(chain, NATIVE));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(reads).toStrictEqual([]);
    });

    it("fails on an asset the chain does not have", async () => {
        const { chain } = fakeAssetHub({ pools: [USDT] });
        expect(unwrapErr(await readAssetFacts(chain, USDT)).message).toMatch(/no such asset/);
    });

    it("returns a read that did not answer on the error channel", async () => {
        const { chain } = fakeAssetHub({});
        chain.assetHub.query.Assets.Asset.getValue = async () => {
            throw new Error("socket closed");
        };
        const error = unwrapErr(await readAssetFacts(chain, USDT));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toBe("socket closed");
    });
});

describe("priceNativeFeeIn", () => {
    it("asks the pool for the exact-out quote of the native fee, pool fee included, at the best block", async () => {
        const { chain, quotes } = fakeAssetHub({ quote: 123n });
        expect(unwrapOk(await priceNativeFeeIn(chain, USDT, 1_000n))).toBe(123n);
        expect(quotes).toStrictEqual([[USDT, NATIVE, 1_000n, true, { at: "best" }]]);
    });

    it("reads the block it is told to, and names the asset when the pool cannot price it", async () => {
        const { chain, quotes } = fakeAssetHub({ quote: undefined });
        const error = unwrapErr(
            await priceNativeFeeIn(chain, USDT, 1_000n, { at: "finalized", symbol: "USDT" }),
        );
        expect(error.message).toBe("the pool cannot price the dispatch fee in USDT");
        expect(quotes[0][4]).toStrictEqual({ at: "finalized" });
    });

    it("returns a quote that did not answer on the error channel", async () => {
        const { chain } = fakeAssetHub({
            quote: async () => {
                throw new Error("socket closed");
            },
        });
        expect(unwrapErr(await priceNativeFeeIn(chain, USDT, 1_000n)).message).toBe(
            "socket closed",
        );
    });
});
