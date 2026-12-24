// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The direct tier's program over a recording Asset Hub api: the five instructions, every fee read
// keyed by the underlying, the margin it carries and the min_balance it holds back, and the reasons
// it refuses.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { describe, expect, it } from "vitest";
import { NATIVE } from "./asset.js";
import { DepositBelowFeesError, NoPoolPriceError } from "./errors.js";
import {
    buildDirectFundingProgram,
    estimateDirectProgramFees,
    peopleDest,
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
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
/** Stands in for the account's transaction creator; the recording api only records it. */
const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;
const PROGRAM = {
    withdrawUnderlying: 5_100_000n,
    payFeesUnderlying: 88_605n,
    remoteFeesCash: 50_000n,
    beneficiaryHex: BENEFICIARY_HEX,
    network: NETWORK,
    transfer: "teleport" as const,
    maxWeight: { ref_time: 5n, proof_size: 6n },
};

const instruction = (args: ExecuteArgs, type: string) =>
    args.message.value.find((i) => i.type === type)?.value as never;

describe("buildDirectFundingProgram", () => {
    const args = buildDirectFundingProgram(PROGRAM) as unknown as ExecuteArgs;

    it("withdraws the underlying, pays the fees in it, teleports the rest, refunds the surplus, with no exchange", () => {
        expect(args.message.value.map((i) => i.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "InitiateTransfer",
            "RefundSurplus",
            "DepositAsset",
        ]);
        expect(instruction(args, "WithdrawAsset")).toEqual([
            { id: CASH_LOCATION, fun: { type: "Fungible", value: PROGRAM.withdrawUnderlying } },
        ]);
        expect((instruction(args, "PayFees") as { asset: Fungible }).asset).toEqual({
            id: CASH_LOCATION,
            fun: { type: "Fungible", value: PROGRAM.payFeesUnderlying },
        });
        const transfer = instruction(args, "InitiateTransfer") as {
            destination: unknown;
            remote_fees: { value: { value: Fungible[] } };
            assets: unknown;
            remote_xcm: Instruction[];
        };
        expect(transfer.destination).toEqual(peopleDest(NETWORK));
        expect(transfer.remote_fees.value.value[0]).toEqual({
            id: CASH_LOCATION,
            fun: { type: "Fungible", value: PROGRAM.remoteFeesCash },
        });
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
        expect(args.max_weight).toEqual(PROGRAM.maxWeight);
    });
});

/** An Asset Hub api that records the fee reads the estimate makes. */
function recordingApi(
    opts: { minBalance?: bigint | undefined; dispatchExternal?: bigint | undefined } = {},
) {
    const seen: {
        assetRead?: unknown;
        localFeeAsset?: unknown;
        deliveryAsset?: unknown;
        feeCreator?: unknown;
        feeOptions?: unknown;
        quote?: unknown[];
        executed: ExecuteArgs[];
    } = { executed: [] };
    const api = {
        query: {
            Assets: {
                Asset: {
                    getValue: async (id: unknown) => {
                        seen.assetRead = id;
                        const minBalance = "minBalance" in opts ? opts.minBalance : 1n;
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
                            return 17_910_000n;
                        },
                    };
                },
            },
        },
        apis: {
            XcmPaymentApi: {
                query_xcm_weight: async () => ({
                    success: true,
                    value: { ref_time: 2_904_318_000n, proof_size: 23_335n },
                }),
                query_weight_to_asset_fee: async (_weight: unknown, asset: unknown) => {
                    seen.localFeeAsset = asset;
                    return { success: true, value: 5_095n };
                },
                query_delivery_fees: async (_dest: unknown, _message: unknown, asset: unknown) => {
                    seen.deliveryAsset = asset;
                    return {
                        success: true,
                        value: { value: [{ fun: { type: "Fungible", value: 75_455n } }] },
                    };
                },
            },
            AssetConversionApi: {
                quote_price_tokens_for_exact_tokens: async (...args: unknown[]) => {
                    seen.quote = args;
                    return "dispatchExternal" in opts ? opts.dispatchExternal : 4_435n;
                },
            },
        },
    };
    return { chain: { assetHub: api as never }, seen };
}

describe("estimateDirectProgramFees", () => {
    const input = {
        network: NETWORK,
        beneficiaryHex: BENEFICIARY_HEX,
        depositUnderlying: 5_143_041n,
        remoteFeesCash: 50_000n,
        transfer: "teleport" as const,
        feePayer: FEE_PAYER,
    };

    it("prices execution, delivery and the dispatch in the underlying, as measured on Paseo, and holds back min_balance plus the cushioned allowance", async () => {
        const { chain, seen } = recordingApi();
        const fees = unwrapOk(await estimateDirectProgramFees({ chain, ...input }));
        expect(seen.assetRead).toBe(50000413);
        const asset = { type: "V5", value: CASH_LOCATION };
        expect(seen.localFeeAsset).toEqual(asset);
        expect(seen.deliveryAsset).toEqual(asset);
        expect(seen.feeCreator).toBe(FEE_PAYER);
        expect(seen.feeOptions).toEqual({ asset: CASH_LOCATION });
        expect(seen.quote).toEqual([CASH_LOCATION, NATIVE, 17_910_000n, true, { at: "best" }]);
        // Every call it prices or dry-runs declares the weighed weight, never the fallback ceiling.
        for (const args of seen.executed) {
            expect(args.max_weight).toEqual({ ref_time: 2_904_318_000n, proof_size: 23_335n });
        }
        // The program it prices is carved from the deposit: everything but the min_balance is
        // withdrawn, which keeps the account alive, and the measured fees go to the fees register.
        const priced = seen.executed.at(-1)!;
        expect(instruction(priced, "WithdrawAsset")).toEqual([
            { id: CASH_LOCATION, fun: { type: "Fungible", value: input.depositUnderlying - 1n } },
        ]);
        expect((instruction(priced, "PayFees") as { asset: Fungible }).asset).toEqual({
            id: CASH_LOCATION,
            fun: { type: "Fungible", value: 5_095n + 75_455n },
        });
        expect(fees).toEqual({
            localExternal: 5_095n,
            deliveryExternal: 75_455n,
            feeAllowanceExternal: withFeeMargin(5_095n + 75_455n),
            minBalanceExternal: 1n,
            heldBackExternal: 1n + withFeeMargin(5_095n + 75_455n),
            dispatchNative: 17_910_000n,
            dispatchExternal: 4_435n,
            maxWeight: { ref_time: 2_904_318_000n, proof_size: 23_335n },
        });
    });

    it("refuses a deposit that does not cover what is held back, an asset Asset Hub does not know, and an unpriceable dispatch", async () => {
        const short = unwrapErr(
            await estimateDirectProgramFees({
                chain: recordingApi().chain,
                ...input,
                depositUnderlying: 1n,
            }),
        );
        expect(short.message).toMatch(/does not cover/);
        expect(isErrorOf(short, DepositBelowFeesError)).toBe(true);
        expect(
            unwrapErr(
                await estimateDirectProgramFees({
                    chain: recordingApi({ minBalance: undefined }).chain,
                    ...input,
                }),
            ).message,
        ).toMatch(/no such asset/);
        const unpriced = unwrapErr(
            await estimateDirectProgramFees({
                chain: recordingApi({ dispatchExternal: undefined }).chain,
                ...input,
            }),
        );
        expect(unpriced.message).toMatch(/cannot price the dispatch fee/);
        expect(isErrorOf(unpriced, NoPoolPriceError)).toBe(true);
    });
});
