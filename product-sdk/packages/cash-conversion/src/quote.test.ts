// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The quote over the sizing tests' two chains, with the asset records, the PSM and the runtime
// questions it asks before it sizes: what it decides for each kind of asset, what it refuses and
// when, and which of the network and the transfer it reads for itself.

import { STACK_GENESIS } from "@parity/product-sdk-descriptors/stacks";
import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import {
    type Location,
    NATIVE,
    assetHubLocal,
    canConvert,
    localAssetId,
    readAssetFacts,
} from "./asset.js";
import type { CashTransfer } from "./cash-transfer.js";
import {
    CashConversionError,
    CashConversionInputError,
    NoCashTransferError,
    NoPoolPriceError,
    StackDescriptorError,
} from "./errors.js";
import { type FundingQuoteInput, quoteFunding } from "./quote.js";
import type { ConversionRoute } from "./route.js";
import {
    type ExecuteArgs,
    FEE_PAYER,
    MIN_BALANCE,
    NETWORK,
    scriptedChains,
} from "./sizing.fixture.js";
import { sizeFunding } from "./sizing.js";
import { peopleUnder } from "./stack.fixture.js";

const CASH = NETWORK.cash.location;
const USDT = assetHubLocal(1984);
const USDC = assetHubLocal(1337);
const SYMBOL: Record<number, string> = { 50000413: "CASH", 1337: "USDC", 1984: "USDT" };

// 10 CASH, with a headroom of 1%.
const TARGET = 10_000_000n;
const SLIPPAGE_BPS = 100n;

/**
 * The chain a quote reads: the two chains the sizing tests script, and on top of them every asset
 * as a sufficient one pooled with the native, a PSM that serves `psmFor` alone, and runtimes that
 * answer the trust questions with `transfer`. `asked` lists, in order, each read of the chain
 * spec, of a runtime's version, of an asset's record and of the PSM, and `executed` the programs
 * the sizing built.
 */
function quotedChains(
    opts: {
        insufficient?: number;
        unpooled?: number;
        missing?: number;
        psmFor?: number;
        transfer?: CashTransfer | "none";
        genesis?: string;
    } = {},
) {
    const asked: string[] = [];
    const { context, executed } = scriptedChains({ noPoolFor: opts.unpooled });
    const sized = context.chain as unknown as {
        assetHub: { query: object };
        individuality: object;
    };
    const transfer = opts.transfer ?? "teleport";
    const runtime = {
        getUnsafeApi: () => ({
            constants: {
                System: {
                    Version: async () => {
                        asked.push("runtime version");
                        return { apis: [["0x2609be83ac4468dc", 1]] };
                    },
                },
            },
            apis: {
                TrustedQueryApi: {
                    is_trusted_teleporter: async () => ({
                        success: true,
                        value: transfer === "teleport",
                    }),
                    is_trusted_reserve: async () => ({
                        success: true,
                        value: transfer === "reserve",
                    }),
                },
            },
        }),
    };
    const chain = {
        assetHub: {
            ...sized.assetHub,
            query: {
                ...sized.assetHub.query,
                Assets: {
                    Asset: {
                        getValue: async (id: number) => {
                            asked.push(`record of ${SYMBOL[id]}`);
                            if (id === opts.missing) return undefined;
                            return {
                                min_balance: MIN_BALANCE[id],
                                is_sufficient: id !== opts.insufficient,
                            };
                        },
                    },
                    Metadata: {
                        getValue: async (id: number) => ({
                            symbol: new TextEncoder().encode(SYMBOL[id]),
                            decimals: 6,
                        }),
                    },
                },
                AssetConversion: {
                    Pools: {
                        getValue: async ([, asset]: [Location, Location]) =>
                            localAssetId(asset) === opts.unpooled ? undefined : 1,
                    },
                },
                Psm: {
                    Psm: {
                        getValue: async () => {
                            asked.push("PSM");
                            return {
                                max_debt: 1_000_000_000_000n,
                                min_swap_amount: 1_000_000n,
                                internal_decimals: 6,
                            };
                        },
                    },
                    ExternalAssets: {
                        getValue: async (_internal: Location, external: Location) =>
                            localAssetId(external) === opts.psmFor
                                ? { status: { type: "AllEnabled" }, decimals: 6 }
                                : undefined,
                    },
                    AssetCeilingWeight: {
                        getValue: async () => 1_000_000,
                        getEntries: async () => [{ value: 1_000_000 }],
                    },
                    PsmDebt: { getValue: async () => 0n, getEntries: async () => [{ value: 0n }] },
                    MintingFee: { getValue: async () => 5_000 },
                    RedemptionFee: { getValue: async () => 5_000 },
                },
            },
        },
        individuality: { ...sized.individuality, ...peopleUnder() },
        raw: {
            assetHub: {
                ...runtime,
                getChainSpecData: async () => {
                    asked.push("chain spec");
                    return { genesisHash: opts.genesis ?? "0xa" };
                },
            },
            individuality: runtime,
        },
    } as unknown as FundingQuoteInput["chain"];
    return { chain, asked, executed };
}

/** A quote of `TARGET` at `SLIPPAGE_BPS`, given the network and the transfer unless `given` says otherwise. */
const quote = (
    chain: FundingQuoteInput["chain"],
    asset: Location,
    given: Partial<FundingQuoteInput> = {},
) =>
    quoteFunding({
        chain,
        asset,
        target: TARGET,
        slippageBps: SLIPPAGE_BPS,
        feePayer: FEE_PAYER,
        network: NETWORK,
        transfer: "teleport",
        ...given,
    });

/** How each program the sizing built sends its CASH to People. */
const sentBy = (executed: ExecuteArgs[]) => [
    ...new Set(
        executed.map(
            (args) =>
                (
                    args.message.value.find((step) => step.type === "InitiateTransfer")?.value as {
                        remote_fees: { type: string };
                    }
                ).remote_fees.type,
        ),
    ),
];

describe("quoteFunding", () => {
    it("decides the route of each kind of asset and sizes the deposit on it", async () => {
        const routes: Array<[Location, ConversionRoute]> = [
            [NATIVE, { tier: "pool" }],
            [CASH, { tier: "direct" }],
            [USDC, { tier: "pool", external: USDC }],
            [USDT, { tier: "psm", external: USDT, feeRate: 5_000 }],
        ];
        for (const [asset, route] of routes) {
            const { chain } = quotedChains({ psmFor: 1984 });
            const sizing = unwrapOk(
                await sizeFunding({
                    chain,
                    network: NETWORK,
                    transfer: "teleport",
                    feePayer: FEE_PAYER,
                    route,
                    target: TARGET,
                    slippageBps: SLIPPAGE_BPS,
                }),
            );
            expect(unwrapOk(await quote(chain, asset))).toEqual({
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
                route,
                sizing,
            });
        }
    });

    it("sizes with the slippage it was asked with, and carries it", async () => {
        const { chain } = quotedChains();
        const tight = unwrapOk(await quote(chain, USDC, { slippageBps: 0n }));
        const loose = unwrapOk(await quote(chain, USDC, { slippageBps: 9_999n }));
        expect([tight.slippageBps, loose.slippageBps]).toEqual([0n, 9_999n]);
        expect(loose.sizing.askedDeposit).toBeGreaterThan(tight.sizing.askedDeposit);
    });

    it("refuses a target or a slippage out of range before it reads anything", async () => {
        const refused = async (given: Partial<FundingQuoteInput>, message: RegExp) => {
            const { chain, asked, executed } = quotedChains();
            const error = unwrapErr(
                await quote(chain, USDC, { network: undefined, transfer: undefined, ...given }),
            );
            expect(isErrorOf(error, CashConversionInputError)).toBe(true);
            expect(error.message).toMatch(message);
            expect([asked, executed]).toEqual([[], []]);
        };
        await refused({ target: 0n }, /a target of 0 is not above zero/);
        await refused({ target: -1n }, /a target of -1 is not above zero/);
        await refused({ slippageBps: -1n }, /slippageBps of -1 basis points is not between 0 and/);
        await refused({ slippageBps: 10_000n }, /slippageBps of 10000 basis points is not between/);
    });

    it("refuses an asset an empty account cannot hold, before it chooses a route", async () => {
        const { chain, asked, executed } = quotedChains({ insufficient: 1337 });
        const error = unwrapErr(await quote(chain, USDC));
        expect(error.message).toBe(
            "USDC is not a sufficient asset: an account holding nothing else cannot hold it",
        );
        expect(isErrorOf(error, NoPoolPriceError)).toBe(false);
        expect([asked, executed]).toEqual([["record of USDC"], []]);
    });

    it("refuses an asset with no pool with the native as one that has no price", async () => {
        const { chain, asked, executed } = quotedChains({ unpooled: 1337 });
        const error = unwrapErr(await quote(chain, USDC));
        expect(isErrorOf(error, NoPoolPriceError)).toBe(true);
        expect(error.message).toBe("USDC has no pool with the native");
        expect([asked, executed]).toEqual([["record of USDC"], []]);
    });

    it("refuses what canConvert refuses, and nothing else", async () => {
        for (const opts of [{}, { insufficient: 1337 }, { unpooled: 1337 }]) {
            const { chain } = quotedChains(opts);
            const facts = unwrapOk(await readAssetFacts(chain, USDC));
            expect([opts, (await quote(chain, USDC)).ok]).toEqual([opts, canConvert(facts)]);
        }
        // An asset that is neither is refused as one that cannot be held.
        const neither = quotedChains({ insufficient: 1984, unpooled: 1984 });
        const error = unwrapErr(await quote(neither.chain, USDT));
        expect(error.message).toMatch(/USDT is not a sufficient asset/);
    });

    it("refuses an asset Asset Hub does not have", async () => {
        const { chain, executed } = quotedChains({ missing: 1337 });
        expect(unwrapErr(await quote(chain, USDC)).message).toMatch(/Asset Hub has no such asset/);
        expect(executed).toEqual([]);
    });

    it("asks for no record of the native, which has none", async () => {
        const { chain, asked } = quotedChains();
        expect((await quote(chain, NATIVE)).ok).toBe(true);
        expect(asked.filter((read) => read.startsWith("record of"))).toEqual([]);
    });

    it("checks the asset CASH is backed by as any other asset", async () => {
        // The direct tier pays its fees in the asset, which a pool with the native prices.
        const { chain } = quotedChains({ unpooled: 50000413 });
        expect(isErrorOf(unwrapErr(await quote(chain, CASH)), NoPoolPriceError)).toBe(true);
        expect((await quote(quotedChains({ insufficient: 50000413 }).chain, CASH)).ok).toBe(false);
    });

    it("reads the network and the transfer when it is given neither, then the asset, then the PSM", async () => {
        const { chain, asked, executed } = quotedChains({
            genesis: STACK_GENESIS.paseo.AssetHub,
            transfer: "reserve",
        });
        const read = unwrapOk(
            await quote(chain, USDC, { network: undefined, transfer: undefined }),
        );
        expect([...new Set(asked)]).toEqual([
            "chain spec",
            "runtime version",
            "record of USDC",
            "PSM",
        ]);
        expect(sentBy(executed)).toEqual(["ReserveDeposit"]);
        // The same quote as with that network and that transfer handed in.
        const given = quotedChains();
        expect(read).toEqual(unwrapOk(await quote(given.chain, USDC, { transfer: "reserve" })));
    });

    it("uses the network and the transfer it is given, and reads neither", async () => {
        // A chain no known stack has, whose runtimes would answer with another transfer.
        const { chain, asked, executed } = quotedChains({ genesis: "0xdead", transfer: "reserve" });
        expect((await quote(chain, USDC)).ok).toBe(true);
        expect(asked).not.toContain("chain spec");
        expect(asked).not.toContain("runtime version");
        expect(sentBy(executed)).toEqual(["Teleport"]);
    });

    it("fails as the step that failed did, and sizes nothing after it", async () => {
        const unknown = quotedChains({ genesis: "0xdead" });
        const noStack = unwrapErr(await quote(unknown.chain, USDC, { network: undefined }));
        expect(isErrorOf(noStack, StackDescriptorError)).toBe(true);
        expect(unknown.asked).toEqual(["chain spec"]);

        const untrusted = quotedChains({ transfer: "none" });
        const noTransfer = unwrapErr(await quote(untrusted.chain, USDC, { transfer: undefined }));
        expect(isErrorOf(noTransfer, NoCashTransferError)).toBe(true);
        expect(untrusted.executed).toEqual([]);

        // The native's own pool, which no record names, gives no price: the sizing says so.
        const unpriced = quotedChains({ unpooled: 50000413 });
        const noPrice = unwrapErr(await quote(unpriced.chain, NATIVE));
        expect(isErrorOf(noPrice, NoPoolPriceError)).toBe(true);
        expect(noPrice.message).toMatch(/no pool quotes this amount/);
        expect(isErrorOf(noPrice, CashConversionError)).toBe(true);
    });
});
