// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Asset Hub and People as the tests that size a deposit script them: fixed prices and fees, so
// every figure a tier asks for can be worked out by hand. Vitest skips this file, since it is not
// a test file, and the build never imports it.
import { unwrapOk } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { AccountId } from "polkadot-api";
import { type Location, isNative, localAssetId } from "./asset.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

export const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1500 },
            { role: "People", genesisHash: "0xb", paraId: 1502 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 50000413 }],
        coinage: { chain: "People", instance: 0 },
    }),
);
export const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;

/** The native one unit of each asset is worth in the scripted pools. */
export const NATIVE_PER_UNIT: Record<number, bigint> = {
    50000413: 4_000n,
    1337: 4_400n,
    1984: 4_200n,
};
export const MIN_BALANCE: Record<number, bigint> = { 50000413: 1n, 1337: 70_000n, 1984: 70_000n };
/** What People charges to run the forwarded program, in CASH. */
export const PEOPLE_CHARGE = 48n;
export const DISPATCH_NATIVE = 20_000_000n;
export const EXISTENTIAL_DEPOSIT = 100_000_000n;
export const LOCAL = { native: 21_000_000n, asset: 2_000n };
export const DELIVERY = { native: 300_000_000n, asset: 30_000n };
/**
 * What each scripted pool holds of its asset: deep enough that no deposit here moves the price by
 * a whole unit of the delivery fee. The asset-fed pool tier prices that fee after its own
 * exchange, rounded up, so it carries 30,001 where the other tiers carry the 30,000 quoted.
 */
export const ASSET_RESERVE = 10n ** 15n;

export type Instruction = { type: string; value: unknown };
export type ExecuteArgs = { message: { value: Instruction[] }; max_weight: unknown };
export type Fungible = { id: unknown; fun: { type: string; value: bigint } };

/**
 * Asset Hub and People with fixed prices and fees. A pool prices linearly, which a real one does
 * not, so the sums stay checkable by hand.
 */
export function scriptedChains(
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
