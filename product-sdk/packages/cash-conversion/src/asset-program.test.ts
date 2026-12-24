// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The asset-fed pool tier's program over a recording Asset Hub api: the seven instructions and their
// filters, the fee estimate's asset on every read, the delivery fee it prices after the program's
// own exchange, the margin it carries and the min_balance it holds back, the dry run it asks for
// the real forwarded program, and the reasons it refuses.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { describe, expect, it } from "vitest";
import { NATIVE, assetHubLocal } from "./asset.js";
import { DepositBelowFeesError, NoPoolPriceError } from "./errors.js";
import {
    FUNDING_PROGRAM_MAX_WEIGHT,
    buildAssetFundingProgram,
    estimateAssetProgramFees,
    forwardedProgramStandIn,
    peopleDest,
    pricedAfterSpend,
    withFeeMargin,
} from "./funding-program.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

type Instruction = { type: string; value: unknown };
type Fungible = { id: unknown; fun: { type: string; value: bigint } };
type ExecuteArgs = { message: { value: Instruction[] }; max_weight: unknown };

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
const CASH_LOCATION = NETWORK.cash.location;
const USDC = assetHubLocal(1337);
const USDT = assetHubLocal(1984);
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
/** Stands in for the account's transaction creator; the recording api only records it. */
const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;
/** USDC's min_balance on Paseo Asset Hub Next, as the scripted chain answers it. */
const MIN_BALANCE = 70_000n;
/** The USDC in the scripted USDC/PAS pool. */
const ASSET_RESERVE = 20_000_000_000n;
const PROGRAM = {
    asset: USDC,
    withdrawAsset: 5_012_345n,
    payFeesAsset: 12_345n,
    minNativeOut: 47_000_000_000n,
    minUnderlyingOut: 5_100_000n,
    remoteFeesCash: 300_000n,
    beneficiaryHex: BENEFICIARY_HEX,
    network: NETWORK,
    transfer: "teleport" as const,
    maxWeight: { ref_time: 5n, proof_size: 6n },
};

const instruction = (args: ExecuteArgs, type: string) =>
    args.message.value.find((i) => i.type === type)?.value as never;
const exchanges = (args: ExecuteArgs) =>
    args.message.value
        .filter((i) => i.type === "ExchangeAsset")
        .map(
            (i) =>
                i.value as {
                    give: { type: string; value: unknown };
                    want: Fungible[];
                    maximal: boolean;
                },
        );

describe("buildAssetFundingProgram", () => {
    const args = buildAssetFundingProgram(PROGRAM) as unknown as ExecuteArgs;

    it("withdraws the asset, pays the fees in it, exchanges twice, teleports the CASH, refunds the surplus", () => {
        expect(args.message.value.map((i) => i.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "ExchangeAsset",
            "ExchangeAsset",
            "InitiateTransfer",
            "RefundSurplus",
            "DepositAsset",
        ]);
        const withdrawn = instruction(args, "WithdrawAsset") as Fungible[];
        expect(withdrawn).toEqual([
            { id: USDC, fun: { type: "Fungible", value: PROGRAM.withdrawAsset } },
        ]);
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        expect(payFees).toEqual({
            id: USDC,
            fun: { type: "Fungible", value: PROGRAM.payFeesAsset },
        });
        expect(args.max_weight).toEqual(PROGRAM.maxWeight);
    });

    it("gives the asset the fees leave for the native with its floor, then names the native for CASH with the requirement as the floor", () => {
        const [first, second] = exchanges(args);
        expect(first!.give).toEqual({
            type: "Definite",
            value: [
                {
                    id: USDC,
                    fun: { type: "Fungible", value: PROGRAM.withdrawAsset - PROGRAM.payFeesAsset },
                },
            ],
        });
        expect(first!.want).toEqual([
            { id: NATIVE, fun: { type: "Fungible", value: PROGRAM.minNativeOut } },
        ]);
        expect(first!.maximal).toBe(true);
        // The second exchange names the native.
        expect(second!.give).toEqual({
            type: "Wild",
            value: {
                type: "AllOf",
                value: { id: NATIVE, fun: { type: "Fungible", value: undefined } },
            },
        });
        expect(second!.want).toEqual([
            { id: CASH_LOCATION, fun: { type: "Fungible", value: PROGRAM.minUnderlyingOut } },
        ]);
        expect(second!.maximal).toBe(true);
    });

    it("teleports the holding to the account on People with the earmark, and deposits the refund back on the account", () => {
        const transfer = instruction(args, "InitiateTransfer") as {
            destination: unknown;
            remote_fees: { type: string; value: { type: string; value: Fungible[] } };
            preserve_origin: boolean;
            assets: Array<{ type: string; value: unknown }>;
            remote_xcm: Instruction[];
        };
        expect(transfer.destination).toEqual(peopleDest(NETWORK));
        expect(transfer.remote_fees.value.value[0]!.fun.value).toBe(PROGRAM.remoteFeesCash);
        expect(transfer.remote_fees.value.value[0]!.id).toEqual(CASH_LOCATION);
        expect(transfer.preserve_origin).toBe(false);
        // The transfer names the CASH, so an asset swept into the holding stays behind.
        expect(transfer.assets).toEqual([
            {
                type: "Teleport",
                value: {
                    type: "Wild",
                    value: {
                        type: "AllOf",
                        value: { id: CASH_LOCATION, fun: { type: "Fungible", value: undefined } },
                    },
                },
            },
        ]);
        expect(transfer.remote_xcm.map((i) => i.type)).toEqual([
            "SetHints",
            "RefundSurplus",
            "DepositAsset",
        ]);
        const refund = instruction(args, "DepositAsset") as {
            assets: unknown;
            beneficiary: { interior: { value: { value: { id: string } } } };
        };
        expect(refund.assets).toEqual({ type: "Wild", value: { type: "AllCounted", value: 1 } });
        expect(refund.beneficiary.interior.value.value.id).toBe(BENEFICIARY_HEX);
    });
});

const toPeople = { type: "V5", value: peopleDest(NETWORK) };

/** An Asset Hub api that records the fee reads and the calls the estimate makes. */
function recordingApi(
    opts: {
        dispatchNative?: bigint;
        localExternal?: bigint;
        deliveryExternal?: bigint;
        /** The asset's min_balance; undefined is an asset Asset Hub does not know. */
        minBalance?: bigint | undefined;
        /** The pool's asset price for the native dispatch fee; undefined is the runtime's "cannot". */
        dispatchExternal?: bigint | undefined;
        /** What a dry run of the program forwards to People, when the account is given. */
        forwarded?: unknown;
        /**
         * The asset pool's reserves, native then asset; undefined is a pool the runtime does not
         * know.
         */
        reserves?: [bigint, bigint] | undefined;
    } = {},
) {
    const seen: {
        executed: ExecuteArgs[];
        weighed?: ExecuteArgs["message"];
        localFeeAsset?: unknown;
        delivery?: unknown[];
        feeCreator?: unknown;
        feeOptions?: unknown;
        quote?: unknown[];
        reserves?: unknown[];
        dryRun?: unknown[];
        assetRead?: unknown;
    } = { executed: [] };
    const api = {
        query: {
            Assets: {
                Asset: {
                    getValue: async (id: unknown) => {
                        seen.assetRead = id;
                        const minBalance = "minBalance" in opts ? opts.minBalance : MIN_BALANCE;
                        return minBalance === undefined ? undefined : { min_balance: minBalance };
                    },
                },
            },
        },
        tx: {
            PolkadotXcm: {
                execute: (args: ExecuteArgs) => {
                    seen.executed.push(args);
                    return {
                        decodedCall: {
                            type: "PolkadotXcm",
                            value: { type: "execute", value: args },
                        },
                        getEstimatedFees: async (creator: unknown, options: unknown) => {
                            seen.feeCreator = creator;
                            seen.feeOptions = options;
                            return opts.dispatchNative ?? 1_000_000_000n;
                        },
                    };
                },
            },
        },
        apis: {
            XcmPaymentApi: {
                query_xcm_weight: async (message: ExecuteArgs["message"]) => {
                    seen.weighed = message;
                    return { success: true, value: { ref_time: 1_000_000n, proof_size: 1_000n } };
                },
                query_weight_to_asset_fee: async (_weight: unknown, asset: unknown) => {
                    seen.localFeeAsset = asset;
                    return { success: true, value: opts.localExternal ?? 4_000n };
                },
                query_delivery_fees: async (...args: unknown[]) => {
                    seen.delivery = args;
                    return {
                        success: true,
                        value: {
                            value: [
                                { fun: { type: "Fungible", value: opts.deliveryExternal ?? 250n } },
                            ],
                        },
                    };
                },
            },
            AssetConversionApi: {
                quote_price_tokens_for_exact_tokens: async (...args: unknown[]) => {
                    seen.quote = args;
                    return "dispatchExternal" in opts ? opts.dispatchExternal : 70_000n;
                },
                get_reserves: async (...args: unknown[]) => {
                    seen.reserves = args;
                    return "reserves" in opts ? opts.reserves : [10n ** 15n, ASSET_RESERVE];
                },
            },
            DryRunApi: {
                dry_run_call: async (...args: unknown[]) => {
                    seen.dryRun = args;
                    return {
                        success: true,
                        value: {
                            execution_result: { success: true, value: {} },
                            emitted_events: [],
                            forwarded_xcms: opts.forwarded ? [[toPeople, [opts.forwarded]]] : [],
                        },
                    };
                },
            },
        },
    };
    return { chain: { assetHub: api as never }, seen };
}

describe("forwardedProgramStandIn", () => {
    it("mirrors the reserve program People receives: the CASH deposited twice as a reserve asset", () => {
        const standIn = forwardedProgramStandIn(NETWORK, 5_100_000n, BENEFICIARY_HEX, "reserve");
        expect(standIn.value.map((i) => i.type)).toEqual([
            "ReserveAssetDeposited",
            "PayFees",
            "ReserveAssetDeposited",
            "ClearOrigin",
            "SetHints",
            "RefundSurplus",
            "DepositAsset",
            "SetTopic",
        ]);
    });
});

describe("pricedAfterSpend", () => {
    it("raises the fee by the square of the asset reserve's growth, rounded up", () => {
        // No spend leaves the price as it stands.
        expect(pricedAfterSpend(28_857n, 20_000_000_000n, 0n)).toBe(28_857n);
        // Doubling the reserve halves the native's and so quadruples the fee, exactly.
        expect(pricedAfterSpend(250n, 1_000n, 1_000n)).toBe(1_000n);
        // A move under a unit still rounds up to one.
        expect(pricedAfterSpend(10n, 1_000_000_000_000n, 1n)).toBe(11n);
        // A spend a quarter of the reserve: 25/16 as much.
        expect(pricedAfterSpend(32_000n, 20_000_000_000n, 5_000_000_000n)).toBe(50_000n);
    });
});

describe("estimateAssetProgramFees", () => {
    const input = {
        network: NETWORK,
        asset: USDC,
        beneficiaryHex: BENEFICIARY_HEX,
        depositAsset: 5_400_000n,
        minNativeOut: 41_000_000_000n,
        minUnderlyingOut: 5_100_000n,
        remoteFeesCash: 300_000n,
        transfer: "teleport" as const,
        feePayer: FEE_PAYER,
    };

    it("prices execution, delivery and the dispatch all in the asset, and holds back min_balance plus the cushioned allowance", async () => {
        const { chain, seen } = recordingApi({
            dispatchNative: 1_234n,
            localExternal: 2_256n,
            deliveryExternal: 28_857n,
            dispatchExternal: 8_765n,
        });
        const fees = unwrapOk(await estimateAssetProgramFees({ chain, ...input }));
        expect(seen.assetRead).toBe(1337);
        // The weighed shape is the program itself, carved from the deposit with a quarter of it as
        // the allowance and floors the exchanges cannot miss.
        expect(seen.weighed!.value.map((i) => i.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "ExchangeAsset",
            "ExchangeAsset",
            "InitiateTransfer",
            "RefundSurplus",
            "DepositAsset",
        ]);
        const weighed = { message: seen.weighed!, max_weight: undefined };
        expect((instruction(weighed, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            input.depositAsset - MIN_BALANCE,
        );
        expect(exchanges(weighed)[0]!.want[0]!.fun.value).toBe(1n);
        expect(exchanges(weighed)[1]!.want[0]!.fun.value).toBe(1n);
        // Every fee read is keyed by the asset.
        expect(seen.localFeeAsset).toEqual({ type: "V5", value: USDC });
        expect(seen.delivery).toEqual([
            { type: "V5", value: peopleDest(NETWORK) },
            forwardedProgramStandIn(NETWORK, input.minUnderlyingOut, BENEFICIARY_HEX, "teleport"),
            { type: "V5", value: USDC },
        ]);
        expect(seen.feeCreator).toBe(FEE_PAYER);
        expect(seen.feeOptions).toEqual({ asset: USDC });
        expect(seen.quote).toEqual([USDC, NATIVE, 1_234n, true, { at: "best" }]);
        // The delivery fee is priced at the asset pool the program's own exchange leaves: 5.4 USDC
        // into 20,000 raises the quoted 28,857 to 28,873, rounded up.
        expect(seen.reserves).toEqual([NATIVE, USDC]);
        // The dispatch probe carries the measured fees, both floors at their real magnitude and the
        // weighed weight. The fee grows with the call's length.
        const dispatchProbe = seen.executed.at(-1)!;
        expect(exchanges(dispatchProbe)[0]!.want[0]!.fun.value).toBe(input.minNativeOut);
        expect(exchanges(dispatchProbe)[1]!.want[0]!.fun.value).toBe(input.minUnderlyingOut);
        expect((instruction(dispatchProbe, "PayFees") as { asset: Fungible }).asset.fun.value).toBe(
            2_256n + 28_873n,
        );
        expect(dispatchProbe.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        expect(fees).toEqual({
            localExternal: 2_256n,
            deliveryExternal: 28_873n,
            feeAllowanceExternal: withFeeMargin(2_256n + 28_873n),
            minBalanceExternal: MIN_BALANCE,
            heldBackExternal: MIN_BALANCE + withFeeMargin(2_256n + 28_873n),
            dispatchNative: 1_234n,
            dispatchExternal: 8_765n,
            maxWeight: { ref_time: 1_000_000n, proof_size: 1_000n },
        });
    });

    it("prices the delivery fee at 25/16 of the quote for a deposit a quarter of the pool's size, and carries it in the allowance", async () => {
        const { chain } = recordingApi({ localExternal: 2_000n, deliveryExternal: 32_000n });
        const fees = unwrapOk(
            await estimateAssetProgramFees({ chain, ...input, depositAsset: ASSET_RESERVE / 4n }),
        );
        expect(fees.deliveryExternal).toBe(50_000n);
        expect(fees.feeAllowanceExternal).toBe(withFeeMargin(2_000n + 50_000n));
    });

    it("dry-runs the bare execute as the account for the real forwarded program, with the weighed ceiling", async () => {
        const forwarded = { type: "V5", value: [{ type: "ReceiveTeleportedAsset", value: [] }] };
        const { chain, seen } = recordingApi({ forwarded });
        unwrapOk(await estimateAssetProgramFees({ chain, ...input, dryRunFrom: "5Account" }));
        expect(seen.dryRun![0]).toEqual({
            type: "system",
            value: { type: "Signed", value: "5Account" },
        });
        const call = seen.dryRun![1] as {
            type: string;
            value: { type: string; value: ExecuteArgs };
        };
        expect(call.type).toBe("PolkadotXcm");
        expect(call.value.type).toBe("execute");
        // Both floors at one: a real deposit is a quarter short of the target in this probe, and a
        // floor the exchanges cannot reach would fail the dry run and lose the forwarded program.
        expect(exchanges(call.value.value)[0]!.want[0]!.fun.value).toBe(1n);
        expect(exchanges(call.value.value)[1]!.want[0]!.fun.value).toBe(1n);
        expect(call.value.value.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        expect(seen.delivery![1]).toBe(forwarded);
        expect(seen.feeCreator).toBe(FEE_PAYER);
    });

    it("never hands the pool tier's fallback ceiling to a call it prices or dry-runs", async () => {
        const { chain, seen } = recordingApi({ forwarded: { type: "V5", value: [] } });
        unwrapOk(await estimateAssetProgramFees({ chain, ...input, dryRunFrom: "5Account" }));
        expect(seen.executed.length).toBeGreaterThan(0);
        for (const args of seen.executed) {
            expect(args.max_weight).not.toEqual(FUNDING_PROGRAM_MAX_WEIGHT);
            expect(args.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        }
    });

    it("reads the asset under its own id, pays in it and carves the program from it, whichever asset feeds the program", async () => {
        const { chain, seen } = recordingApi();
        unwrapOk(await estimateAssetProgramFees({ chain, ...input, asset: USDT }));
        expect(seen.assetRead).toBe(1984);
        expect(seen.reserves).toEqual([NATIVE, USDT]);
        expect(seen.feeOptions).toEqual({ asset: USDT });
        const withdrawn = (args: ExecuteArgs) =>
            (instruction(args, "WithdrawAsset") as Fungible[]).map((asset) => asset.id);
        expect(withdrawn({ message: seen.weighed!, max_weight: undefined })).toEqual([USDT]);
        expect(seen.executed.map(withdrawn)).toEqual([[USDT]]);
    });

    it("refuses a deposit that does not cover what is held back, an asset Asset Hub does not know, a pool with no reserves, and an unpriceable dispatch", async () => {
        const short = unwrapErr(
            await estimateAssetProgramFees({
                chain: recordingApi().chain,
                ...input,
                depositAsset: 90_000n,
            }),
        );
        expect(short.message).toMatch(/does not cover/);
        expect(isErrorOf(short, DepositBelowFeesError)).toBe(true);
        expect(
            unwrapErr(
                await estimateAssetProgramFees({
                    chain: recordingApi({ minBalance: undefined }).chain,
                    ...input,
                }),
            ).message,
        ).toMatch(/no such asset/);
        for (const reserves of [undefined, [10n ** 15n, 0n] as [bigint, bigint]]) {
            const empty = unwrapErr(
                await estimateAssetProgramFees({
                    chain: recordingApi({ reserves }).chain,
                    ...input,
                }),
            );
            expect(empty.message).toMatch(/pool holds no reserves/);
            expect(isErrorOf(empty, NoPoolPriceError)).toBe(true);
        }
        const unpriced = unwrapErr(
            await estimateAssetProgramFees({
                chain: recordingApi({ dispatchExternal: undefined }).chain,
                ...input,
            }),
        );
        expect(unpriced.message).toMatch(/cannot price the dispatch fee/);
        expect(isErrorOf(unpriced, NoPoolPriceError)).toBe(true);
    });
});
