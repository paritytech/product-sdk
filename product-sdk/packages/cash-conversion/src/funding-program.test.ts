// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The pool tier's program and its fee estimate over a recording Asset Hub api, the destination fee
// read off a dry run on People, the earmark it becomes, and the claimer named under the network's
// relay.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { AccountId } from "polkadot-api";
import { describe, expect, it } from "vitest";
import { NATIVE } from "./asset.js";
import { CashConversionError, DepositBelowFeesError, NoPoolPriceError } from "./errors.js";
import {
    FUNDING_PROGRAM_MAX_WEIGHT,
    buildFundingProgram,
    claimer,
    convertibleOf,
    destinationEarmark,
    estimateDestinationFeeCash,
    estimateFundingProgramFees,
    forwardedProgramStandIn,
    peopleDest,
    receivedIn,
    unpricedDispatch,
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
const BENEFICIARY = new Uint8Array(32).fill(7);
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;
const BUY = 5_100_000n;
const BUFFER = 100_000n;

const PROGRAM = {
    withdrawNative: 50_000_000_000n,
    payFeesNative: 2_000_000_000n,
    minUnderlyingOut: BUY,
    remoteFeesCash: BUFFER,
    beneficiaryHex: BENEFICIARY_HEX,
    network: NETWORK,
    transfer: "teleport" as const,
};

const instruction = (args: ExecuteArgs, type: string) =>
    args.message.value.find((i) => i.type === type)?.value as never;

describe("buildFundingProgram", () => {
    const args = buildFundingProgram(PROGRAM) as unknown as ExecuteArgs;

    it("withdraws the native, pays the fees in it, exchanges the rest for CASH and teleports it", () => {
        expect(args.message.value.map((i) => i.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "ExchangeAsset",
            "InitiateTransfer",
        ]);
        expect(instruction(args, "WithdrawAsset")).toEqual([
            { id: NATIVE, fun: { type: "Fungible", value: PROGRAM.withdrawNative } },
        ]);
        expect((instruction(args, "PayFees") as { asset: Fungible }).asset).toEqual({
            id: NATIVE,
            fun: { type: "Fungible", value: PROGRAM.payFeesNative },
        });
        const exchange = instruction(args, "ExchangeAsset") as {
            give: unknown;
            want: Fungible[];
            maximal: boolean;
        };
        // Everything the fees leave is given; the floor is the requirement itself.
        expect(exchange.give).toEqual({
            type: "Definite",
            value: [{ id: NATIVE, fun: { type: "Fungible", value: 48_000_000_000n } }],
        });
        expect(exchange.want).toEqual([
            { id: CASH_LOCATION, fun: { type: "Fungible", value: BUY } },
        ]);
        expect(exchange.maximal).toBe(true);
        const transfer = instruction(args, "InitiateTransfer") as {
            destination: unknown;
            remote_fees: unknown;
            assets: unknown;
            remote_xcm: Instruction[];
        };
        expect(transfer.destination).toEqual(peopleDest(NETWORK));
        expect(transfer.remote_fees).toEqual({
            type: "Teleport",
            value: {
                type: "Definite",
                value: [{ id: CASH_LOCATION, fun: { type: "Fungible", value: BUFFER } }],
            },
        });
        // The transfer names the CASH as Asset Hub keys it, so nothing else leaves the holding.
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
        // No refund on this tier: the allowances are exact, and the account is empty by the end.
        expect(args.max_weight).toEqual(FUNDING_PROGRAM_MAX_WEIGHT);
    });

    it("declares the weight ceiling it is given", () => {
        const maxWeight = { ref_time: 7n, proof_size: 8n };
        expect((buildFundingProgram({ ...PROGRAM, maxWeight }) as ExecuteArgs).max_weight).toEqual(
            maxWeight,
        );
    });
});

describe("claimer", () => {
    it("names the account under the network People does, which is what a claim must match", () => {
        expect(claimer(BENEFICIARY_HEX, NETWORK)).toEqual({
            parents: 0,
            interior: {
                type: "X1",
                value: {
                    type: "AccountId32",
                    value: { network: { type: "Polkadot", value: undefined }, id: BENEFICIARY_HEX },
                },
            },
        });
        const kusama = { ...NETWORK, relayNetwork: { type: "Kusama", value: undefined } as const };
        expect(
            (claimer(BENEFICIARY_HEX, kusama).interior.value.value as { network: unknown }).network,
        ).toEqual({ type: "Kusama", value: undefined });
    });
});

const toPeople = { type: "V5", value: peopleDest(NETWORK) };

/** An Asset Hub api that records the fee reads and the calls the pool tier's estimate makes. */
function recordingApi(
    opts: {
        dispatchNative?: bigint;
        localNative?: bigint;
        deliveryNative?: bigint;
        forwarded?: unknown;
    } = {},
) {
    const seen: {
        executed: ExecuteArgs[];
        weighed?: ExecuteArgs["message"];
        localFeeAsset?: unknown;
        delivery?: unknown[];
        feeCreator?: unknown;
        feeOptions?: unknown;
        dryRun?: unknown[];
    } = { executed: [] };
    const api = {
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
                    return { success: true, value: opts.localNative ?? 400_000_000n };
                },
                query_delivery_fees: async (...args: unknown[]) => {
                    seen.delivery = args;
                    return {
                        success: true,
                        value: {
                            value: [
                                {
                                    fun: {
                                        type: "Fungible",
                                        value: opts.deliveryNative ?? 25_000_000n,
                                    },
                                },
                            ],
                        },
                    };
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

describe("estimateFundingProgramFees", () => {
    const input = {
        network: NETWORK,
        beneficiaryHex: BENEFICIARY_HEX,
        nativeBalance: 50_000_000_000n,
        minUnderlyingOut: BUY,
        remoteFeesCash: BUFFER,
        transfer: "teleport" as const,
        feePayer: FEE_PAYER,
    };

    it("prices execution and delivery in native, exactly, and the dispatch on the final call", async () => {
        const { chain, seen } = recordingApi({
            dispatchNative: 900_000_000n,
            localNative: 400_000_000n,
            deliveryNative: 25_000_000n,
        });
        const fees = unwrapOk(await estimateFundingProgramFees({ chain, ...input }));
        expect(fees).toEqual({
            localNative: 400_000_000n,
            deliveryNative: 25_000_000n,
            payFeesNative: 425_000_000n,
            dispatchNative: 900_000_000n,
            maxWeight: { ref_time: 1_000_000n, proof_size: 1_000n },
        });
        // The weighed shape is the program itself; every fee read is in the native.
        expect(seen.weighed!.value.map((i) => i.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "ExchangeAsset",
            "InitiateTransfer",
        ]);
        expect(seen.localFeeAsset).toEqual({ type: "V5", value: NATIVE });
        expect(seen.delivery).toEqual([
            toPeople,
            forwardedProgramStandIn(NETWORK, BUY, BENEFICIARY_HEX, "teleport"),
            { type: "V5", value: NATIVE },
        ]);
        // The dispatch probe carries the exact fees and the weighed weight, and no fee asset: the
        // native pays.
        const dispatchProbe = seen.executed.at(-1)!;
        expect((instruction(dispatchProbe, "PayFees") as { asset: Fungible }).asset.fun.value).toBe(
            425_000_000n,
        );
        expect(dispatchProbe.max_weight).toEqual(fees.maxWeight);
        expect(seen.feeCreator).toBe(FEE_PAYER);
        expect(seen.feeOptions).toBeUndefined();
        expect(seen.dryRun).toBeUndefined();
    });

    it("dry-runs the program as the account for the real forwarded program, with no exchange floor", async () => {
        const forwarded = { type: "V5", value: [{ type: "ReceiveTeleportedAsset", value: [] }] };
        const { chain, seen } = recordingApi({ forwarded });
        unwrapOk(await estimateFundingProgramFees({ chain, ...input, dryRunFrom: "5Account" }));
        expect(seen.dryRun![0]).toEqual({
            type: "system",
            value: { type: "Signed", value: "5Account" },
        });
        const call = seen.dryRun![1] as { value: { value: ExecuteArgs } };
        const exchange = instruction(call.value.value, "ExchangeAsset") as { want: Fungible[] };
        expect(exchange.want[0]!.fun.value).toBe(1n);
        expect(seen.delivery![1]).toBe(forwarded);
    });

    it("refuses a native balance that does not cover the program's own fees", async () => {
        const { chain } = recordingApi({ localNative: 400_000_000n, deliveryNative: 25_000_000n });
        const error = unwrapErr(
            await estimateFundingProgramFees({ chain, ...input, nativeBalance: 425_000_000n }),
        );
        expect(isErrorOf(error, DepositBelowFeesError)).toBe(true);
        expect(error.message).toMatch(/does not cover the program's own fees/);
    });
});

describe("receivedIn", () => {
    it("sums what the receive instructions carry, the earmark and the transfer alike", () => {
        const program = forwardedProgramStandIn(NETWORK, BUY, BENEFICIARY_HEX, "reserve");
        expect(receivedIn(program)).toBe(2n * BUY);
        expect(receivedIn({ type: "V5", value: [{ type: "ClearOrigin" }] })).toBe(0n);
        // A program whose body is not an instruction list carries nothing.
        expect(receivedIn({ type: "V5" })).toBe(0n);
    });
});

describe("destinationEarmark", () => {
    it("is the sized over-buy, or 1% of the target when that is more, and never zero", () => {
        expect(destinationEarmark(BUY, BUFFER)).toBe(BUFFER); // 1% of 5.1 is 0.051 < 0.1
        expect(destinationEarmark(50_000_000n, BUFFER)).toBe(500_000n); // 1% of 50 is 0.5 > 0.1
        expect(destinationEarmark(0n, 0n)).toBe(1n);
    });
});

describe("convertibleOf", () => {
    const fees = { what: "asset program", dispatchFee: 2_257n, heldBack: 70_000n + 36_625n };

    it("is the deposit less the dispatch fee and what stays out of the conversion", () => {
        expect(convertibleOf({ ...fees, deposit: 12_000_000n })).toBe(11_891_118n);
    });

    it("refuses a deposit those leave nothing of, by name, and takes one that leaves a single unit", () => {
        const exact = fees.dispatchFee + fees.heldBack;
        expect(convertibleOf({ ...fees, deposit: exact + 1n })).toBe(1n);
        for (const deposit of [exact, exact - 1n, 0n]) {
            let thrown: unknown;
            try {
                convertibleOf({ ...fees, deposit });
            } catch (error) {
                thrown = error;
            }
            expect(isErrorOf(thrown, DepositBelowFeesError)).toBe(true);
            expect((thrown as Error).message).toBe(
                `asset program: ${deposit} does not cover the dispatch fee 2257 and the 106625 held back for fees`,
            );
        }
    });

    it("keeps the dispatch fee's margin out too while the rest still covers what the target takes", () => {
        // The fee of 2,257 with its margin is 2,483.
        const afterFee = 12_000_000n - 2_257n - fees.heldBack;
        const afterMargin = 12_000_000n - 2_483n - fees.heldBack;
        const carve = (needed: bigint) => convertibleOf({ ...fees, deposit: 12_000_000n, needed });
        expect(carve(11_000_000n)).toBe(afterMargin);
        expect(carve(afterMargin)).toBe(afterMargin);
        // A tighter deposit gives up as much of the margin as the target takes.
        expect(carve(afterMargin + 1n)).toBe(afterMargin + 1n);
        expect(carve(afterFee)).toBe(afterFee);
        // And never the priced fee: what the fee leaves is all there is.
        expect(carve(afterFee + 1n)).toBe(afterFee);
    });

    it("refuses a deposit the fee and what is held back leave nothing of, whatever the target takes", () => {
        const exact = fees.dispatchFee + fees.heldBack;
        expect(convertibleOf({ ...fees, deposit: exact + 1n, needed: 5n })).toBe(1n);
        expect(() => convertibleOf({ ...fees, deposit: exact, needed: 5n })).toThrow(
            DepositBelowFeesError,
        );
    });

    it("names no dispatch fee where none is charged yet, as in a fee estimate", () => {
        expect(() =>
            convertibleOf({ what: "fee estimate", deposit: 5n, dispatchFee: 0n, heldBack: 5n }),
        ).toThrow("fee estimate: 5 does not cover the 5 held back for fees");
    });
});

describe("unpricedDispatch", () => {
    it("names the failure, and keeps a pool without a price apart from a read that failed", () => {
        const noPrice = new NoPoolPriceError("the pool cannot price the dispatch fee in USDT");
        const unpriced = unpricedDispatch("fee estimate", noPrice);
        expect(isErrorOf(unpriced, NoPoolPriceError)).toBe(true);
        expect(unpriced.message).toBe(
            "fee estimate: the pool cannot price the dispatch fee in USDT",
        );
        expect(unpriced.cause).toBe(noPrice);

        const closed = new CashConversionError("socket closed");
        const failed = unpricedDispatch("fee estimate", closed);
        expect(isErrorOf(failed, NoPoolPriceError)).toBe(false);
        expect(failed.message).toBe("fee estimate: socket closed");
        expect(failed.cause).toBe(closed);
    });
});

describe("estimateDestinationFeeCash", () => {
    const deposited = (who: string, amount: bigint) => ({
        type: "Assets",
        value: {
            type: "Deposited",
            value: { asset_id: NETWORK.cash.locationOnPeople, who, amount },
        },
    });
    const peopleApiDryRunning = (
        calls: { origin?: unknown; program?: unknown },
        events: unknown[],
    ) =>
        ({
            apis: {
                DryRunApi: {
                    dry_run_xcm: async (origin: unknown, program: unknown) => {
                        calls.origin = origin;
                        calls.program = program;
                        return {
                            success: true,
                            value: {
                                execution_result: { type: "Complete", value: { used: {} } },
                                emitted_events: events,
                            },
                        };
                    },
                },
            },
        }) as never;
    const common = {
        network: NETWORK,
        beneficiaryHex: BENEFICIARY_HEX,
        amount: BUY,
        transfer: "teleport" as const,
    };

    it("dry-runs the forwarded program on People as Asset Hub and reads the fee the beneficiary loses, a tenth on top", async () => {
        const calls: { origin?: unknown; program?: unknown } = {};
        // Two teleports of BUY reach People; 43 goes to the fee receiver, the rest to the
        // beneficiary. The estimate carries 48.
        const events = [
            deposited(AccountId(42).dec(BENEFICIARY), 2n * BUY - 43n),
            deposited(AccountId(42).dec(new Uint8Array(32).fill(9)), 43n),
        ];
        const fee = unwrapOk(
            await estimateDestinationFeeCash({
                chain: { individuality: peopleApiDryRunning(calls, events) },
                ...common,
            }),
        );
        expect(fee).toBe(withFeeMargin(43n));
        expect(fee).toBe(48n);
        expect(calls.origin).toEqual({
            type: "V5",
            value: {
                parents: 1,
                interior: { type: "X1", value: { type: "Parachain", value: 1500 } },
            },
        });
        const program = calls.program as { value: Array<{ type: string; value?: unknown }> };
        expect(program.value.map((i) => i.type)).toEqual([
            "ReceiveTeleportedAsset",
            "PayFees",
            "ReceiveTeleportedAsset",
            "ClearOrigin",
            "SetHints",
            "RefundSurplus",
            "DepositAsset",
            "SetTopic",
        ]);
        expect((program.value[0]!.value as Array<{ id: unknown }>)[0]!.id).toEqual(
            NETWORK.cash.locationOnPeople,
        );
    });

    it("fails when the program does not complete on People or nothing reaches the beneficiary", async () => {
        const failing = {
            apis: {
                DryRunApi: {
                    dry_run_xcm: async () => ({
                        success: true,
                        value: {
                            execution_result: {
                                type: "Incomplete",
                                value: {
                                    used: {},
                                    error: { index: 1, error: { type: "TooExpensive" } },
                                },
                            },
                            emitted_events: [],
                        },
                    }),
                },
            },
        } as never;
        expect(
            unwrapErr(
                await estimateDestinationFeeCash({ chain: { individuality: failing }, ...common }),
            ).message,
        ).toMatch(/fails on People with TooExpensive/);
        const strangerOnly = peopleApiDryRunning({}, [
            deposited(AccountId(42).dec(new Uint8Array(32).fill(9)), 43n),
        ]);
        expect(
            unwrapErr(
                await estimateDestinationFeeCash({
                    chain: { individuality: strangerOnly },
                    ...common,
                }),
            ).message,
        ).toMatch(/nothing reached the beneficiary/);
    });
});
