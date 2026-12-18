// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Locations round-trip to pallet-assets ids, and the facts about an asset come from the pallet
// its location names: pallet-assets for a local id, pallet-foreign-assets for anything else.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import {
    type AssetHubAssetReads,
    type AssetHubDepositReads,
    type AssetHubFeeQuotes,
    type AssetHubPoolQuotes,
    type Location,
    NATIVE,
    assetHubLocal,
    canConvert,
    isNative,
    localAssetId,
    priceNativeFeeIn,
    quoteExactIn,
    quoteExactOut,
    readAssetFacts,
    readDeposit,
    sameLocation,
} from "./asset.js";
import { CashConversionError, NoPoolPriceError } from "./errors.js";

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

    it("reads the block it is told to, and fails with NoPoolPriceError naming the asset when the pool cannot price it", async () => {
        const { chain, quotes } = fakeAssetHub({ quote: undefined });
        const error = unwrapErr(
            await priceNativeFeeIn(chain, USDT, 1_000n, { at: "finalized", symbol: "USDT" }),
        );
        expect(isErrorOf(error, NoPoolPriceError)).toBe(true);
        expect(error.message).toBe("the pool cannot price the dispatch fee in USDT");
        expect(quotes[0][4]).toStrictEqual({ at: "finalized" });
    });

    it("returns a quote that did not answer on the error channel, as a failed read and not as a pool without a price", async () => {
        const { chain } = fakeAssetHub({
            quote: async () => {
                throw new Error("socket closed");
            },
        });
        const error = unwrapErr(await priceNativeFeeIn(chain, USDT, 1_000n));
        expect(error.message).toBe("socket closed");
        expect(isErrorOf(error, NoPoolPriceError)).toBe(false);
    });
});

const EXISTENTIAL_DEPOSIT = 100n;

/**
 * An Asset Hub holding the given balances, recording each read with its keys and its block. With
 * `consumers`, the chain keeps the account open.
 */
function fakeBalances(held: {
    native?: bigint;
    consumers?: number;
    local?: Record<number, bigint>;
    foreign?: bigint;
}) {
    const reads: unknown[][] = [];
    const api: AssetHubDepositReads = {
        constants: { Balances: { ExistentialDeposit: async () => EXISTENTIAL_DEPOSIT } },
        query: {
            System: {
                Account: {
                    getValue: async (who, options) => {
                        reads.push(["System.Account", who, options]);
                        const free = held.native ?? 0n;
                        return {
                            consumers: held.consumers ?? 0,
                            providers: free > 0n ? 1 : 0,
                            data: { free, reserved: 0n, frozen: 0n },
                        };
                    },
                },
            },
            Assets: {
                Account: {
                    getValue: async (id, who, options) => {
                        reads.push(["Assets.Account", id, who, options]);
                        const balance = held.local?.[id];
                        return balance === undefined ? undefined : { balance };
                    },
                },
            },
            ForeignAssets: {
                Account: {
                    getValue: async (id, who, options) => {
                        reads.push(["ForeignAssets.Account", id, who, options]);
                        return held.foreign === undefined ? undefined : { balance: held.foreign };
                    },
                },
            },
        },
    };
    return { chain: { assetHub: api }, reads };
}

describe("readDeposit", () => {
    const WHO = "5Account";

    it("reads the native the account can send, a local asset by id and a foreign one by location, each from its own pallet", async () => {
        const { chain, reads } = fakeBalances({ native: 7n, local: { 1984: 8n }, foreign: 9n });
        expect(unwrapOk(await readDeposit(chain, NATIVE, WHO))).toBe(7n);
        expect(unwrapOk(await readDeposit(chain, USDT, WHO))).toBe(8n);
        expect(unwrapOk(await readDeposit(chain, KSM, WHO))).toBe(9n);
        expect(reads).toStrictEqual([
            ["System.Account", WHO, { at: "best" }],
            ["Assets.Account", 1984, WHO, { at: "best" }],
            ["ForeignAssets.Account", KSM, WHO, { at: "best" }],
        ]);
    });

    it("leaves the existential deposit out of the native of an account the chain keeps open, and of any account when told to", async () => {
        const closable = fakeBalances({ native: 700n }).chain;
        const keptOpen = fakeBalances({ native: 700n, consumers: 1 }).chain;
        expect(unwrapOk(await readDeposit(closable, NATIVE, WHO))).toBe(700n);
        expect(unwrapOk(await readDeposit(keptOpen, NATIVE, WHO))).toBe(600n);
        expect(unwrapOk(await readDeposit(closable, NATIVE, WHO, { keepAlive: true }))).toBe(600n);
    });

    it("is nothing where the account holds none of the asset", async () => {
        const { chain } = fakeBalances({ local: { 1337: 8n } });
        expect(unwrapOk(await readDeposit(chain, USDT, WHO))).toBe(0n);
        expect(unwrapOk(await readDeposit(chain, KSM, WHO))).toBe(0n);
        expect(unwrapOk(await readDeposit(chain, NATIVE, WHO))).toBe(0n);
    });

    it("reads the block it is told to, a tag or a hash", async () => {
        const { chain, reads } = fakeBalances({});
        await readDeposit(chain, NATIVE, WHO, { at: "finalized" });
        await readDeposit(chain, USDT, WHO, { at: "0xb10c" });
        await readDeposit(chain, KSM, WHO, { at: "finalized" });
        expect(reads.map((read) => read.at(-1))).toStrictEqual([
            { at: "finalized" },
            { at: "0xb10c" },
            { at: "finalized" },
        ]);
    });

    it("returns a read that did not answer on the error channel", async () => {
        const { chain } = fakeBalances({});
        chain.assetHub.query.Assets.Account.getValue = async () => {
            throw new Error("socket closed");
        };
        const error = unwrapErr(await readDeposit(chain, USDT, WHO));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toBe("socket closed");
    });
});

/** A pool answering both quotes with `answer`, recording which was asked and with what. */
function fakePool(answer: bigint | undefined | (() => Promise<bigint | undefined>)) {
    const asked: unknown[][] = [];
    const quote =
        (name: string) =>
        async (...args: unknown[]) => {
            asked.push([name, ...args]);
            return typeof answer === "function" ? answer() : answer;
        };
    const api: AssetHubPoolQuotes = {
        apis: {
            AssetConversionApi: {
                quote_price_exact_tokens_for_tokens: quote("exact in"),
                quote_price_tokens_for_exact_tokens: quote("exact out"),
            },
        },
    };
    return { chain: { assetHub: api }, asked };
}

describe("the pool quotes", () => {
    it("quoteExactIn asks what an amount buys, the pool's fee taken, at the best block", async () => {
        const { chain, asked } = fakePool(42n);
        expect(unwrapOk(await quoteExactIn(chain, NATIVE, USDT, 1_000n))).toBe(42n);
        expect(asked).toStrictEqual([["exact in", NATIVE, USDT, 1_000n, true, { at: "best" }]]);
    });

    it("quoteExactIn answers null, not an error, when the chain gives no price, as for a pair with no pool", async () => {
        const { chain } = fakePool(undefined);
        expect(unwrapOk(await quoteExactIn(chain, NATIVE, USDT, 1_000n))).toBeNull();
    });

    it("quoteExactOut asks what buys an amount, the pool's fee included, at the best block", async () => {
        const { chain, asked } = fakePool(42n);
        expect(unwrapOk(await quoteExactOut(chain, USDT, NATIVE, 1_000n))).toBe(42n);
        expect(asked).toStrictEqual([["exact out", USDT, NATIVE, 1_000n, true, { at: "best" }]]);
    });

    it("quoteExactOut fails with NoPoolPriceError when the pool cannot price it, which a caller can tell from a read that failed", async () => {
        const unpriced = unwrapErr(
            await quoteExactOut(fakePool(undefined).chain, USDT, NATIVE, 1_000n),
        );
        expect(isErrorOf(unpriced, NoPoolPriceError)).toBe(true);
        expect(unpriced.message).toMatch(/no pool quotes this amount/);
        const dead = fakePool(async () => {
            throw new Error("socket closed");
        });
        const failed = unwrapErr(await quoteExactOut(dead.chain, USDT, NATIVE, 1_000n));
        expect(isErrorOf(failed, CashConversionError)).toBe(true);
        expect(isErrorOf(failed, NoPoolPriceError)).toBe(false);
    });

    it("both read the block they are told to and return a quote that did not answer on the error channel", async () => {
        const { chain, asked } = fakePool(1n);
        await quoteExactIn(chain, NATIVE, USDT, 1n, { at: "finalized" });
        await quoteExactOut(chain, NATIVE, USDT, 1n, { at: "finalized" });
        expect(asked.map((call) => call.at(-1))).toStrictEqual([
            { at: "finalized" },
            { at: "finalized" },
        ]);
        const dead = fakePool(async () => {
            throw new Error("socket closed");
        });
        expect(unwrapErr(await quoteExactIn(dead.chain, NATIVE, USDT, 1n)).message).toBe(
            "socket closed",
        );
        expect(unwrapErr(await quoteExactOut(dead.chain, NATIVE, USDT, 1n)).message).toBe(
            "socket closed",
        );
    });
});
