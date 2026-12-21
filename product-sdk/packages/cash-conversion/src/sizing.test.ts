// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Sizing over two scripted chains with fixed prices and fees, so every figure a tier asks for can
// be worked out by hand: the deposit asked, the figure the gate is held to, what stays out of the
// conversion, and the same sums run backwards for a deposit that has already landed.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { AccountId } from "polkadot-api";
import { describe, expect, it } from "vitest";
import { type Location, NATIVE, assetHubLocal, isNative, localAssetId } from "./asset.js";
import {
    CashConversionError,
    CashConversionInputError,
    DepositBelowFeesError,
    NoPoolPriceError,
    TargetBelowFeesError,
} from "./errors.js";
import type { ConversionRoute } from "./route.js";
import {
    assetDepositNeeded,
    psmDepositNeeded,
    quoteAssetForCash,
    quoteCashForAsset,
    quoteDepositValue,
    sizeFunding,
    withHeadroom,
} from "./sizing.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1500 },
            { role: "People", genesisHash: "0xb", paraId: 1502 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 50000413 }],
        coinage: { chain: "People", instance: 0 },
    }),
);
const CASH = NETWORK.cash.location;
const USDT = assetHubLocal(1984);
const USDC = assetHubLocal(1337);
const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;

/** The headroom these tests ask: 1%. */
const SLIPPAGE_BPS = 100n;

const DIRECT: ConversionRoute = { tier: "direct" };
const PSM: ConversionRoute = { tier: "psm", external: USDT, feeRate: 5_000 };
const POOL_FED_USDC: ConversionRoute = { tier: "pool", external: USDC };
const POOL: ConversionRoute = { tier: "pool" };

/** The native one unit of each asset is worth in the scripted pools. */
const NATIVE_PER_UNIT: Record<number, bigint> = { 50000413: 4_000n, 1337: 4_400n, 1984: 4_200n };
const MIN_BALANCE: Record<number, bigint> = { 50000413: 1n, 1337: 70_000n, 1984: 70_000n };
/** What People charges to run the forwarded program, in CASH. */
const PEOPLE_CHARGE = 48n;
const DISPATCH_NATIVE = 20_000_000n;
const EXISTENTIAL_DEPOSIT = 100_000_000n;
/** What the native ask carries for an account the chain keeps open. */
const KEEP_ALIVE = EXISTENTIAL_DEPOSIT + DISPATCH_NATIVE;
const LOCAL = { native: 21_000_000n, asset: 2_000n };
const DELIVERY = { native: 300_000_000n, asset: 30_000n };
/**
 * What each scripted pool holds of its asset: deep enough that no deposit here moves the price by
 * a whole unit of the delivery fee. The asset-fed pool tier prices that fee after its own
 * exchange, rounded up, so it carries 30,001 where the other tiers carry the 30,000 quoted.
 */
const ASSET_RESERVE = 10n ** 15n;

type Instruction = { type: string; value: unknown };
type ExecuteArgs = { message: { value: Instruction[] }; max_weight: unknown };
type Fungible = { id: unknown; fun: { type: string; value: bigint } };

/**
 * Asset Hub and People with fixed prices and fees. A pool prices linearly, which a real one does
 * not, so the sums stay checkable by hand.
 */
function scriptedChains(
    opts: { noPoolFor?: number; peopleFails?: boolean; deadRead?: boolean } = {},
) {
    const executed: ExecuteArgs[] = [];
    const rateOf = (asset: Location): bigint | undefined => {
        const id = localAssetId(asset);
        return id === undefined || id === opts.noPoolFor ? undefined : NATIVE_PER_UNIT[id];
    };
    // As the chain does: no price for nothing, and an amount below zero cannot even be encoded.
    const unpriced = (amount: bigint) => {
        if (amount < 0n) throw new Error("a negative amount does not encode");
        return amount === 0n;
    };
    const priced = (asset: { value: Location }, figures: { native: bigint; asset: bigint }) => ({
        success: true,
        value: isNative(asset.value) ? figures.native : figures.asset,
    });
    const api = {
        constants: { Balances: { ExistentialDeposit: async () => EXISTENTIAL_DEPOSIT } },
        query: {
            Assets: {
                Asset: {
                    getValue: async (id: number) => {
                        if (opts.deadRead) throw new Error("socket closed");
                        return { min_balance: MIN_BALANCE[id] };
                    },
                },
            },
        },
        tx: {
            PolkadotXcm: {
                execute: (args: ExecuteArgs) => {
                    executed.push(args);
                    return {
                        decodedCall: {
                            type: "PolkadotXcm",
                            value: { type: "execute", value: args },
                        },
                        getEstimatedFees: async () => DISPATCH_NATIVE,
                    };
                },
            },
            Psm: {
                mint: (args: unknown) => ({
                    decodedCall: { type: "Psm", value: { type: "mint", value: args } },
                }),
            },
            Utility: {
                batch_all: (args: unknown) => ({
                    decodedCall: { type: "Utility", value: { type: "batch_all", value: args } },
                    getEstimatedFees: async () => DISPATCH_NATIVE,
                }),
            },
        },
        apis: {
            XcmPaymentApi: {
                query_xcm_weight: async () => ({
                    success: true,
                    value: { ref_time: 1_000_000n, proof_size: 1_000n },
                }),
                query_weight_to_asset_fee: async (_weight: unknown, asset: { value: Location }) =>
                    priced(asset, LOCAL),
                query_delivery_fees: async (
                    _dest: unknown,
                    _message: unknown,
                    asset: { value: Location },
                ) => ({
                    success: true,
                    value: {
                        value: [
                            { fun: { type: "Fungible", value: priced(asset, DELIVERY).value } },
                        ],
                    },
                }),
            },
            AssetConversionApi: {
                // What buys `amountOut` of `get`: native for an asset, or an asset for native.
                quote_price_tokens_for_exact_tokens: async (
                    give: Location,
                    get: Location,
                    amountOut: bigint,
                ) => {
                    const rate = rateOf(isNative(give) ? get : give);
                    if (rate === undefined || unpriced(amountOut)) return undefined;
                    return isNative(give) ? amountOut * rate : (amountOut + rate - 1n) / rate;
                },
                // What `amountIn` of `give` buys: an asset for native, or native for an asset.
                quote_price_exact_tokens_for_tokens: async (
                    give: Location,
                    get: Location,
                    amountIn: bigint,
                ) => {
                    const rate = rateOf(isNative(give) ? get : give);
                    if (rate === undefined || unpriced(amountIn)) return undefined;
                    return isNative(give) ? amountIn / rate : amountIn * rate;
                },
                get_reserves: async (_native: Location, asset: Location) => {
                    const rate = rateOf(asset);
                    return rate === undefined ? undefined : [ASSET_RESERVE * rate, ASSET_RESERVE];
                },
            },
        },
    };
    const peopleApi = {
        apis: {
            DryRunApi: {
                // The stand-in receives the amount twice and deposits what People's charge leaves.
                dry_run_xcm: async (_origin: unknown, program: { value: Instruction[] }) => {
                    if (opts.peopleFails) return { success: false, value: { type: "Unroutable" } };
                    const amount = (program.value[0]!.value as Fungible[])[0]!.fun.value;
                    if (amount < PEOPLE_CHARGE) {
                        const error = { index: 1, error: { type: "TooExpensive" } };
                        return {
                            success: true,
                            value: {
                                execution_result: { type: "Incomplete", value: { error } },
                                emitted_events: [],
                            },
                        };
                    }
                    return {
                        success: true,
                        value: {
                            execution_result: { type: "Complete", value: {} },
                            emitted_events: [
                                {
                                    type: "Assets",
                                    value: {
                                        type: "Deposited",
                                        value: {
                                            who: AccountId().dec(new Uint8Array(32)),
                                            amount: 2n * amount - PEOPLE_CHARGE,
                                        },
                                    },
                                },
                            ],
                        },
                    };
                },
            },
        },
    };
    return {
        context: {
            chain: { assetHub: api as never, individuality: peopleApi as never },
            network: NETWORK,
            transfer: "teleport" as const,
            feePayer: FEE_PAYER,
        },
        executed,
    };
}

const instruction = (args: ExecuteArgs, type: string) =>
    args.message.value.find((i) => i.type === type)?.value as never;
const withdrawn = (args: ExecuteArgs) =>
    (instruction(args, "WithdrawAsset") as Fungible[]).map((asset) => asset.fun.value);
const wanted = (args: ExecuteArgs) =>
    args.message.value
        .filter((i) => i.type === "ExchangeAsset")
        .map((i) => (i.value as { want: Fungible[] }).want[0]!.fun.value);
const earmarked = (args: ExecuteArgs) =>
    (
        instruction(args, "InitiateTransfer") as {
            remote_fees: { value: { value: Fungible[] } };
        }
    ).remote_fees.value.value[0]!.fun.value;

// 10 CASH, with the 48 units People charges and a tenth on top sent along for it.
const TARGET = 10_000_000n;
const BUFFER = 53n;
const BUY = TARGET + BUFFER;
// 1% of what is bought, since that is more than the buffer.
const EARMARK = 100_000n;

describe("the sums a deposit is sized with", () => {
    it("asks a headroom in basis points of the amount, rounded down, and none at zero", () => {
        expect(withHeadroom(9_090_958n, SLIPPAGE_BPS)).toBe(9_181_867n);
        expect(withHeadroom(199n, SLIPPAGE_BPS)).toBe(200n);
        expect(withHeadroom(99n, SLIPPAGE_BPS)).toBe(99n);
        expect(withHeadroom(9_090_958n, 0n)).toBe(9_090_958n);
    });

    it("adds to what must reach the conversion the min_balance and one cushion over every fee", () => {
        const fees = {
            dispatchExternal: 4_546n,
            localExternal: 2_000n,
            deliveryExternal: 30_000n,
            minBalanceExternal: 70_000n,
        };
        // 36,546 of fees and a tenth of them, rounded up, beside the 70,000 that stays.
        expect(assetDepositNeeded(9_090_958n, fees)).toBe(9_090_958n + 70_000n + 40_201n);
        // The PSM tier's is the same sum over the mint that pays the amount out.
        expect(psmDepositNeeded(10_000_053n, PSM as never, fees)).toBe(
            10_050_305n + 70_000n + 40_201n,
        );
    });

    it("quotes an asset for CASH hop by hop: the native that buys the CASH, then the asset that buys that native", async () => {
        const { context } = scriptedChains();
        expect(unwrapOk(await quoteAssetForCash(context.chain, NETWORK, USDC, BUY))).toStrictEqual({
            nativeIn: 40_000_212_000n,
            assetIn: 9_090_958n,
        });
        expect(
            unwrapOk(await quoteCashForAsset(context.chain, NETWORK, USDC, 7_889_799n)),
        ).toStrictEqual({ nativeOut: 34_715_115_600n, cashOut: 8_678_778n });
    });

    it("fails the quote for CASH when a pool gives no price, and answers null for what an asset buys", async () => {
        for (const noPoolFor of [1337, 50000413]) {
            const { context } = scriptedChains({ noPoolFor });
            const error = unwrapErr(await quoteAssetForCash(context.chain, NETWORK, USDC, BUY));
            expect(error.message).toMatch(/no pool quotes this amount/);
            expect(isErrorOf(error, NoPoolPriceError)).toBe(true);
            expect(unwrapOk(await quoteCashForAsset(context.chain, NETWORK, USDC, 1n))).toBeNull();
        }
    });
});

describe("sizeFunding", () => {
    it("the direct tier asks for the target, the buffer, the min_balance and the cushioned fees, and holds the gate to that", async () => {
        const { context, executed } = scriptedChains();
        const sizing = unwrapOk(
            await sizeFunding({
                ...context,
                route: DIRECT,
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        // Dispatch 5,000 (20,000,000 native at 4,000 a unit), execution 2,000, delivery 30,000:
        // 37,000 and a tenth, beside a min_balance of 1.
        expect(sizing).toStrictEqual({
            feesIn: "asset",
            remoteFeeBuffer: BUFFER,
            quotedDeposit: BUY + 1n + 40_700n,
            askedDeposit: BUY + 1n + 40_700n,
            dispatchFee: 5_000n,
            // The min_balance and the allowance: 32,000 of the program's own fees and a tenth.
            heldBack: 1n + 35_200n,
        });
        // The fee probes carry the amounts a real deposit would.
        expect(withdrawn(executed.at(-1)!)).toStrictEqual([BUY - 1n]);
        expect(earmarked(executed.at(-1)!)).toBe(EARMARK);
    });

    it("earmarks a share of what is bought, the buffer included, not of the bare target", async () => {
        const { context, executed } = scriptedChains();
        // 9,999,950 and the 53 sent along is 10,000,003, a hundredth of which is 100,000. A
        // hundredth of the bare target would be 99,999.
        unwrapOk(
            await sizeFunding({
                ...context,
                route: DIRECT,
                target: 9_999_950n,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        expect(earmarked(executed.at(-1)!)).toBe(100_000n);
    });

    it("the PSM tier asks for the mint that pays out the target and the buffer, with the same additions, and no headroom", async () => {
        const { context, executed } = scriptedChains();
        const sizing = unwrapOk(
            await sizeFunding({
                ...context,
                route: PSM,
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        // The mint of 10,050,305 pays out 10,000,053 at 0.5%. Dispatch 4,762 (at 4,200 a unit),
        // execution 2,000, delivery 30,000: 36,762 and a tenth, beside a min_balance of 70,000.
        expect(sizing).toStrictEqual({
            feesIn: "asset",
            remoteFeeBuffer: BUFFER,
            quotedDeposit: 10_050_305n + 70_000n + 40_439n,
            askedDeposit: 10_050_305n + 70_000n + 40_439n,
            dispatchFee: 4_762n,
            heldBack: 70_000n + 35_200n,
        });
        // The probe is a batch carved from that mint's input: the 32,000 of fees beside the CASH
        // minted from what the min_balance and the fees leave of it.
        expect(withdrawn(executed.at(-1)!)).toStrictEqual([32_000n, 9_898_563n]);
        expect(earmarked(executed.at(-1)!)).toBe(EARMARK);
        const unmoved = unwrapOk(
            await sizeFunding({ ...context, route: PSM, target: TARGET, slippageBps: 500n }),
        );
        expect(unmoved).toStrictEqual(sizing);
    });

    it("the asset-fed pool tier holds the gate to the plain two-hop quote and asks the headroom over it, once, on the asset", async () => {
        const { context, executed } = scriptedChains();
        const sizing = unwrapOk(
            await sizeFunding({
                ...context,
                route: POOL_FED_USDC,
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        // 9,090,958 USDC buys the 40,000,212,000 native that buys 10,000,053 CASH; 1% over it is
        // 9,181,867. Dispatch 4,546 (at 4,400 a unit), execution 2,000, delivery 30,001: 36,547
        // and a tenth, beside a min_balance of 70,000.
        expect(sizing).toStrictEqual({
            feesIn: "asset",
            remoteFeeBuffer: BUFFER,
            quotedDeposit: 9_090_958n + 70_000n + 40_202n,
            askedDeposit: 9_181_867n + 70_000n + 40_202n,
            dispatchFee: 4_546n,
            heldBack: 70_000n + 35_202n,
        });
        // The probe is carved from the deposit asked, and carries the quote's two floors.
        const probe = executed.at(-1)!;
        expect(withdrawn(probe)).toStrictEqual([9_181_867n - 70_000n]);
        expect(wanted(probe)).toStrictEqual([40_000_212_000n, BUY]);
        expect(earmarked(probe)).toBe(EARMARK);
    });

    it("the asset-fed pool tier asks the headroom it is told to, and none at zero", async () => {
        const { context } = scriptedChains();
        const size = async (slippageBps: bigint) =>
            unwrapOk(
                await sizeFunding({
                    ...context,
                    route: POOL_FED_USDC,
                    target: TARGET,
                    slippageBps,
                }),
            );
        const none = await size(0n);
        expect(none.askedDeposit).toBe(9_090_958n + 70_000n + 40_202n);
        expect(none).toMatchObject({ quotedDeposit: none.askedDeposit });
        expect((await size(500n)).askedDeposit).toBe(9_545_505n + 70_000n + 40_202n);
    });

    it("the native pool tier asks the pool's quote with the headroom, the native its program spends on fees beside it, and what an account the chain keeps open needs on top", async () => {
        const { context, executed } = scriptedChains();
        const sizing = unwrapOk(
            await sizeFunding({
                ...context,
                route: POOL,
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        // 40,000,212,000 native buys 10,000,053 CASH; 1% over it is 40,400,214,120. Execution
        // 21,000,000, delivery 300,000,000 and dispatch 20,000,000 are carried beside it. On top,
        // and outside what the gate counts, come the existential deposit, which an account the
        // chain keeps open leaves behind, and the dispatch fee of one refused attempt.
        expect(sizing).toStrictEqual({
            feesIn: "native",
            remoteFeeBuffer: BUFFER,
            keepNativeForFees: 341_000_000n,
            askedDeposit: 40_400_214_120n + 341_000_000n + KEEP_ALIVE,
        });
        const probe = executed.at(-1)!;
        expect(withdrawn(probe)).toStrictEqual([40_400_214_120n]);
        expect(wanted(probe)).toStrictEqual([BUY]);
        expect(earmarked(probe)).toBe(EARMARK);
    });

    it("the native pool tier asks the headroom it is told to", async () => {
        const { context } = scriptedChains();
        const size = async (slippageBps: bigint) =>
            unwrapOk(await sizeFunding({ ...context, route: POOL, target: TARGET, slippageBps }));
        expect((await size(0n)).askedDeposit).toBe(40_000_212_000n + 341_000_000n + KEEP_ALIVE);
        expect((await size(500n)).askedDeposit).toBe(42_000_222_600n + 341_000_000n + KEEP_ALIVE);
    });

    it("fails, with nothing to fall back to, when a pool gives no price, People will not run the program, or a read does not answer", async () => {
        const noPool = scriptedChains({ noPoolFor: 50000413 }).context;
        const unpriced = unwrapErr(
            await sizeFunding({
                ...noPool,
                route: POOL,
                target: TARGET,
                slippageBps: SLIPPAGE_BPS,
            }),
        );
        expect(unpriced.message).toMatch(/no pool quotes this amount/);
        expect(isErrorOf(unpriced, NoPoolPriceError)).toBe(true);

        const noPeople = scriptedChains({ peopleFails: true }).context;
        for (const route of [DIRECT, PSM, POOL_FED_USDC, POOL]) {
            const error = unwrapErr(
                await sizeFunding({
                    ...noPeople,
                    route,
                    target: TARGET,
                    slippageBps: SLIPPAGE_BPS,
                }),
            );
            expect(isErrorOf(error, CashConversionError)).toBe(true);
            expect(error.message).toMatch(/destination fee estimate/);
        }

        const dead = scriptedChains({ deadRead: true }).context;
        const unread = unwrapErr(
            await sizeFunding({ ...dead, route: PSM, target: TARGET, slippageBps: SLIPPAGE_BPS }),
        );
        expect(unread.message).toMatch(/socket closed/);
    });

    it("refuses, by a class that names the target and keeps the estimator's refusal, a target too small for the probe to carry its fees, on every tier", async () => {
        const tooSmall = [
            [DIRECT, 30_000n],
            [PSM, 90_000n],
            [POOL_FED_USDC, 100_000n],
            [POOL, 70_000n],
        ] as const;
        for (const [route, target] of tooSmall) {
            const { context } = scriptedChains();
            const small = unwrapErr(
                await sizeFunding({ ...context, route, target, slippageBps: SLIPPAGE_BPS }),
            );
            expect(isErrorOf(small, TargetBelowFeesError)).toBe(true);
            expect(small.message).toBe(
                `a target of ${target} does not cover what its program keeps back for its own fees`,
            );
            expect(small.cause).toBeInstanceOf(DepositBelowFeesError);
        }
    });

    it("refuses a target that is not above zero, and a headroom below zero", async () => {
        const { context } = scriptedChains();
        const refusal = async (amounts: { target: bigint; slippageBps: bigint }) => {
            const error = unwrapErr(await sizeFunding({ ...context, route: POOL, ...amounts }));
            expect(isErrorOf(error, CashConversionInputError)).toBe(true);
            return error.message;
        };
        expect(await refusal({ target: 0n, slippageBps: SLIPPAGE_BPS })).toMatch(
            /target of 0 is not above zero/,
        );
        expect(await refusal({ target: -1n, slippageBps: SLIPPAGE_BPS })).toMatch(
            /target of -1 is not above zero/,
        );
        expect(await refusal({ target: TARGET, slippageBps: -1n })).toMatch(
            /headroom of -1 basis points is below zero/,
        );
    });
});

describe("quoteDepositValue", () => {
    /** Priced to the base unit, so a figure off by one unit shows. */
    const exact = { slippageBps: SLIPPAGE_BPS, claimUnit: 1n };
    const priced = async (
        route: ConversionRoute,
        deposit: bigint,
        pricing: { slippageBps: bigint; claimUnit: bigint } = exact,
        chain = {},
    ) => {
        const { context, executed } = scriptedChains(chain);
        const result = await quoteDepositValue({ ...context, ...pricing, route, deposit });
        return { result, executed };
    };
    const value = async (...args: Parameters<typeof priced>) =>
        unwrapOk((await priced(...args)).result);

    it("the direct tier: the deposit less the min_balance and the cushioned fees, then the buffer, with the deposit as the gate", async () => {
        const { result, executed } = await priced(DIRECT, 8_000_000n);
        // 8,000,000 less 1 and 40,700 is 7,959,299, of which 53 is sent along for People's fee.
        expect(unwrapOk(result)).toStrictEqual({
            feesIn: "asset",
            receive: 7_959_246n,
            remoteFeeBuffer: BUFFER,
            quotedDeposit: 8_000_000n,
        });
        // The fee probe is carved from the deposit, and earmarks a hundredth of it.
        expect(withdrawn(executed.at(-1)!)).toStrictEqual([7_999_999n]);
        expect(earmarked(executed.at(-1)!)).toBe(80_000n);
    });

    it("the PSM tier: what the mint of the rest pays out", async () => {
        const { result, executed } = await priced(PSM, 8_000_000n);
        // 8,000,000 less 70,000 and 40,439 is 7,889,561, which mints 7,850,113 at 0.5%.
        expect(unwrapOk(result)).toStrictEqual({
            feesIn: "asset",
            receive: 7_850_060n,
            remoteFeeBuffer: BUFFER,
            quotedDeposit: 8_000_000n,
        });
        // The probe mints what the min_balance and the 32,000 of fees leave of the deposit.
        expect(withdrawn(executed.at(-1)!)).toStrictEqual([32_000n, 7_858_510n]);
        expect(earmarked(executed.at(-1)!)).toBe(80_000n);
    });

    it("the asset-fed pool tier: what the rest buys through both pools, less the share kept back from the quote", async () => {
        const { result, executed } = await priced(POOL_FED_USDC, 8_000_000n);
        // 8,000,000 less 70,000 and 40,202 is 7,889,798, which buys 8,678,777 CASH; 1% is kept
        // back, leaving 8,591,989.
        expect(unwrapOk(result)).toStrictEqual({
            feesIn: "asset",
            receive: 8_591_936n,
            remoteFeeBuffer: BUFFER,
            quotedDeposit: 8_000_000n,
        });
        // The probe carries the native the whole deposit buys as its first floor.
        const probe = executed.at(-1)!;
        expect(withdrawn(probe)).toStrictEqual([7_930_000n]);
        expect(wanted(probe)).toStrictEqual([35_200_000_000n, 8_000_000n]);
        expect(earmarked(probe)).toBe(80_000n);
        expect(
            (await value(POOL_FED_USDC, 8_000_000n, { ...exact, slippageBps: 0n }))?.receive,
        ).toBe(8_678_777n - BUFFER);
    });

    it("the native pool tier: what the deposit buys once its fee native is out, with that native named and no frozen gate", async () => {
        const { result, executed } = await priced(POOL, 30_000_000_000n);
        // 30,000,000,000 less 341,000,000 buys 7,414,750 CASH; 1% is kept back, leaving 7,340,602.
        expect(unwrapOk(result)).toStrictEqual({
            feesIn: "native",
            receive: 7_340_549n,
            remoteFeeBuffer: BUFFER,
            keepNativeForFees: 341_000_000n,
        });
        const probe = executed.at(-1)!;
        expect(withdrawn(probe)).toStrictEqual([30_000_000_000n]);
        expect(wanted(probe)).toStrictEqual([1n]);
        expect(earmarked(probe)).toBe(300_000_000n);
    });

    it("keeps back the share it is told to, and rounds down to the claim unit it is given", async () => {
        const receive = async (slippageBps: bigint, claimUnit: bigint) =>
            (await value(POOL, 30_000_000_000n, { slippageBps, claimUnit }))?.receive;
        expect(await receive(0n, 1n)).toBe(7_414_750n - BUFFER);
        expect(await receive(0n, 10_000n)).toBe(7_410_000n);
        expect(await receive(SLIPPAGE_BPS, 1_000_000n)).toBe(7_000_000n);
    });

    it("sizes back to the deposit: a fresh quote for what it promises, with nothing kept back either way, asks exactly what arrived, beside what the native ask carries for an account kept open", async () => {
        const { context } = scriptedChains();
        const plain = { slippageBps: 0n, claimUnit: 1n };
        for (const [route, deposit] of [
            [DIRECT, 8_000_000n],
            [PSM, 8_000_000n],
            [POOL_FED_USDC, 8_000_000n],
            [POOL, 30_000_000_000n],
        ] as const) {
            const landed = unwrapOk(
                await quoteDepositValue({ ...context, ...plain, route, deposit }),
            );
            const sizing = unwrapOk(
                await sizeFunding({ ...context, route, target: landed!.receive, slippageBps: 0n }),
            );
            expect(
                sizing.feesIn === "asset" ? sizing.quotedDeposit : sizing.askedDeposit - KEEP_ALIVE,
            ).toBe(deposit);
        }
    });

    it("is null for a deposit the fee probe cannot be carved from, on every tier", async () => {
        expect(await value(DIRECT, 30_000n)).toBeNull();
        expect(await value(PSM, 100_000n)).toBeNull();
        expect(await value(POOL_FED_USDC, 100_000n)).toBeNull();
        expect(await value(POOL, 321_000_000n)).toBeNull();
    });

    it("is null for a deposit that clears the program's own fees but not the cushion over them", async () => {
        // Each clears the fee estimate and leaves nothing once the cushion and the dispatch fee
        // are out: 40,701, 110,439, 110,202 and 341,000,000 are what each tier asks beyond the
        // conversion. One unit more converts.
        expect(await value(DIRECT, 40_701n)).toBeNull();
        expect(await value(PSM, 110_439n)).toBeNull();
        expect(await value(POOL_FED_USDC, 110_202n)).toBeNull();
        expect(await value(POOL_FED_USDC, 105_000n)).toBeNull();
        expect(await value(POOL, 341_000_000n)).toBeNull();
        expect(await value(POOL, 330_000_000n)).toBeNull();
    });

    it("is null, and no failure, for a deposit smaller than what People charges to run a program: a claim unit stands in for it", async () => {
        const hundredths = { slippageBps: SLIPPAGE_BPS, claimUnit: 10_000n };
        expect(await value(DIRECT, 40n, hundredths)).toBeNull();
        expect(await value(DIRECT, 0n, hundredths)).toBeNull();
        // With a claim unit People will not run a transfer of, its fee cannot be read at all.
        const unread = unwrapErr((await priced(DIRECT, 40n, exact)).result);
        expect(unread.message).toMatch(/destination fee estimate/);
    });

    it("is null where less than one claim unit would arrive, and promises the unit where one does", async () => {
        const hundredths = { slippageBps: SLIPPAGE_BPS, claimUnit: 10_000n };
        // 40,701 asked beyond the conversion and 53 sent along leave 9,999 of 50,753.
        expect(await value(DIRECT, 50_753n, hundredths)).toBeNull();
        expect(await value(DIRECT, 50_754n, hundredths)).toMatchObject({ receive: 10_000n });
    });

    it("fails, rather than answering null, when a pool the route goes through gives no price", async () => {
        const noCashPool = { noPoolFor: 50000413 };
        const native = unwrapErr((await priced(POOL, 30_000_000_000n, exact, noCashPool)).result);
        expect(native.message).toMatch(/no pool prices what the deposit converts/);
        expect(isErrorOf(native, NoPoolPriceError)).toBe(true);
        const fed = unwrapErr((await priced(POOL_FED_USDC, 8_000_000n, exact, noCashPool)).result);
        expect(fed.message).toMatch(/no pool prices what the deposit converts/);
        expect(isErrorOf(fed, NoPoolPriceError)).toBe(true);
        const noAssetPool = (await priced(POOL_FED_USDC, 8_000_000n, exact, { noPoolFor: 1337 }))
            .result;
        expect(isErrorOf(unwrapErr(noAssetPool), NoPoolPriceError)).toBe(true);
    });

    it("fails, rather than answering null, when a read does not answer", async () => {
        const { result } = await priced(PSM, 8_000_000n, exact, { deadRead: true });
        expect(unwrapErr(result).message).toMatch(/socket closed/);
    });

    it("refuses a deposit below zero, a claim unit that is not above zero, and a share kept back outside what a quote can lose", async () => {
        const negative = unwrapErr((await priced(POOL, -1n)).result);
        expect(isErrorOf(negative, CashConversionInputError)).toBe(true);
        expect(negative.message).toMatch(/deposit of -1 is below zero/);
        const refusal = async (pricing: { slippageBps: bigint; claimUnit: bigint }) => {
            const error = unwrapErr((await priced(POOL, 30_000_000_000n, pricing)).result);
            expect(isErrorOf(error, CashConversionInputError)).toBe(true);
            return error.message;
        };
        expect(await refusal({ slippageBps: 0n, claimUnit: 0n })).toMatch(/claim unit of 0/);
        expect(await refusal({ slippageBps: -1n, claimUnit: 1n })).toMatch(
            /not between 0 and 9999/,
        );
        expect(await refusal({ slippageBps: 10_000n, claimUnit: 1n })).toMatch(
            /not between 0 and 9999/,
        );
    });
});
