// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// What the package sends a chain while it builds, prices and dry-runs a program, read back through
// that chain's own codecs. The structural chain types let a shape drift from the runtime's without
// a type error, and an encoder lets a missing field or a surplus argument through without
// complaint. So the package's own functions run here against two chains that encode every call's
// arguments and decode them again: a shape the chain would read differently from what was sent
// comes back changed. Two things no codec judges: the order of an asset list, which
// `sortedAssets` has its own test for, and how many items a bounded list may hold.

import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import { unwrapOk } from "@parity/result";
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings";
import { AccountId, type SizedHex, getTypedCodecs } from "polkadot-api";
import { describe, expect, it } from "vitest";
import {
    type Location,
    NATIVE,
    type NetworkId,
    assetHubLocal,
    quoteExactIn,
    quoteExactOut,
    readDeposit,
} from "./asset.js";
import type { CashTransfer } from "./cash-transfer.js";
import {
    type VersionedXcm,
    buildFundingProgram,
    dryRunFundingProgram,
    estimateAssetProgramFees,
    estimateDestinationFeeCash,
    estimateDirectProgramFees,
    estimateFundingProgramFees,
    forwardedProgramStandIn,
    peopleDest,
} from "./funding-program.js";
import { buildPsmBatch, dryRunPsmBatch, estimatePsmBatchFees } from "./psm-batch.js";
import type { PsmRoute } from "./route.js";
import { connectedTo, peopleUnder } from "./stack.fixture.js";
import { type StackDescriptor, conversionNetwork } from "./stack.js";

const PASEO: StackDescriptor = {
    chains: [
        { role: "Relay", genesisHash: `0x${"0c".repeat(32)}` },
        { role: "AssetHub", genesisHash: `0x${"0a".repeat(32)}`, paraId: 1500 },
        { role: "People", genesisHash: `0x${"0b".repeat(32)}`, paraId: 1502 },
    ],
    assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 50000413 }],
    coinage: { chain: "People", instance: 0 },
};
const ASSET_HUB_GENESIS = PASEO.chains[1].genesisHash;
const NETWORK = unwrapOk(await conversionNetwork(connectedTo(ASSET_HUB_GENESIS), PASEO));
const USDT = assetHubLocal(1984);
/** KSM as Polkadot Asset Hub keys it: a foreign asset, which no u32 id can name. */
const KSM: Location = {
    parents: 2,
    interior: {
        type: "X1",
        value: { type: "GlobalConsensus", value: { type: "Kusama", value: undefined } },
    },
};
const ROUTE: PsmRoute = { tier: "psm", external: USDT, feeRate: 5_000 };
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
/** The beneficiary's account under Asset Hub's own SS58 prefix, as a decoded origin prints it. */
const ACCOUNT = AccountId(0).dec(new Uint8Array(32).fill(7));
/** Stands in for the account's transaction creator, which no codec here reads. */
const FEE_PAYER = { creator: "fake" } as unknown as CommonSignerTxCreator;
const TRANSFERS: CashTransfer[] = ["teleport", "reserve"];

type Codec = { enc(value: never): Uint8Array; dec(bytes: Uint8Array): unknown };
/** A call the package made: its arguments as sent, and as the chain's codec reads them. */
type Reading = { call: string; sent: unknown; read: unknown };

const assetHub = await getTypedCodecs(paseo_asset_hub);
const people = await getTypedCodecs(paseo_individuality);
const assetHubTypes = getLookupFn(
    unifyMetadata(decAnyMetadata(await paseo_asset_hub.getMetadata())),
);
/** The extension a transaction names its fee asset in, which the typed codecs leave out. */
const feePayment: Codec = getDynamicBuilder(assetHubTypes).buildDefinition(
    assetHubTypes.metadata.extrinsic.extensions.ChargeAssetTxPayment.type,
);

/**
 * `sent` as the chain reads it, or why its codec will not encode it. Zero bytes follow the
 * encoding, so a fixed-size value that is too short reads back changed even where it is the last
 * thing encoded.
 */
function readBack(codec: Codec, sent: unknown): unknown {
    try {
        const encoded = codec.enc(sent as never);
        const followed = new Uint8Array(encoded.length + 64);
        followed.set(encoded);
        return codec.dec(followed);
    } catch (cause) {
        return `the codec refused it: ${String(cause)}`;
    }
}

/** Whether polkadot-api takes a call's last argument as its read options, by the same test. */
function isReadOptions(last: unknown): boolean {
    if (typeof last !== "object" || last === null) return false;
    if (Object.getPrototypeOf(last) !== Object.prototype) return false;
    return Object.entries(last).every(
        ([key, value]) =>
            (key === "at" && (value === undefined || typeof value === "string")) ||
            (key === "signal" && (value === undefined || value instanceof AbortSignal)),
    );
}

/**
 * Asset Hub and People answering the package's calls with fixed figures, each call's arguments
 * read back through the chain's codec first. The readings are kept rather than asserted on the
 * spot, since the package turns a throw inside a call into an error of its own or, for the dry
 * run that only improves a delivery quote, into no answer at all.
 */
function chains(opts: { forwards?: VersionedXcm; lands?: bigint } = {}) {
    const readings: Reading[] = [];
    const tx = (pallet: string, name: string, codec: Codec) => (args: unknown) => {
        readings.push({ call: `${pallet}.${name}`, sent: args, read: readBack(codec, args) });
        return {
            decodedCall: { type: pallet, value: { type: name, value: args } },
            getEstimatedFees: async (_creator: unknown, options?: { asset?: unknown }) => {
                // What the signer fills the extension with: no tip, and the asset it was given.
                const sent = { tip: 0n, asset_id: options?.asset };
                readings.push({
                    call: "ChargeAssetTxPayment",
                    sent,
                    read: readBack(feePayment, sent),
                });
                return 1_000_000_000n;
            },
        };
    };
    const read =
        <Answer>(call: string, codec: Codec, answer: Answer) =>
        async (...args: unknown[]) => {
            const sent = isReadOptions(args.at(-1)) ? args.slice(0, -1) : args;
            readings.push({ call, sent, read: readBack(codec, sent) });
            return answer;
        };
    const payment = assetHub.apis.XcmPaymentApi;
    const minBalance = { min_balance: 70_000n };
    const holding = { balance: 12_000_000n };
    const api = {
        query: {
            System: {
                Account: {
                    getValue: read("System.Account", assetHub.query.System.Account.args, {
                        consumers: 0,
                        providers: 1,
                        data: { free: 50_000_000_000n, reserved: 0n, frozen: 0n },
                    }),
                },
            },
            Assets: {
                Asset: {
                    getValue: read("Assets.Asset", assetHub.query.Assets.Asset.args, minBalance),
                },
                Account: {
                    getValue: read("Assets.Account", assetHub.query.Assets.Account.args, holding),
                },
            },
            ForeignAssets: {
                Asset: {
                    getValue: read(
                        "ForeignAssets.Asset",
                        assetHub.query.ForeignAssets.Asset.args,
                        minBalance,
                    ),
                },
                Account: {
                    getValue: read(
                        "ForeignAssets.Account",
                        assetHub.query.ForeignAssets.Account.args,
                        holding,
                    ),
                },
            },
        },
        constants: { Balances: { ExistentialDeposit: async () => 100_000_000n } },
        tx: {
            PolkadotXcm: { execute: tx("PolkadotXcm", "execute", assetHub.tx.PolkadotXcm.execute) },
            Psm: { mint: tx("Psm", "mint", assetHub.tx.Psm.mint) },
            Utility: { batch_all: tx("Utility", "batch_all", assetHub.tx.Utility.batch_all) },
        },
        apis: {
            XcmPaymentApi: {
                query_xcm_weight: read("query_xcm_weight", payment.query_xcm_weight.args, {
                    success: true,
                    value: { ref_time: 1_000_000n, proof_size: 1_000n },
                }),
                query_weight_to_asset_fee: read(
                    "query_weight_to_asset_fee",
                    payment.query_weight_to_asset_fee.args,
                    { success: true, value: 4_000n },
                ),
                query_delivery_fees: read("query_delivery_fees", payment.query_delivery_fees.args, {
                    success: true,
                    value: {
                        type: "V5",
                        value: [{ id: NATIVE, fun: { type: "Fungible", value: 250n } }],
                    },
                }),
            },
            AssetConversionApi: {
                quote_price_tokens_for_exact_tokens: read(
                    "quote_price_tokens_for_exact_tokens",
                    assetHub.apis.AssetConversionApi.quote_price_tokens_for_exact_tokens.args,
                    70_000n,
                ),
                quote_price_exact_tokens_for_tokens: read(
                    "quote_price_exact_tokens_for_tokens",
                    assetHub.apis.AssetConversionApi.quote_price_exact_tokens_for_tokens.args,
                    5_100_000n,
                ),
                get_reserves: read(
                    "get_reserves",
                    assetHub.apis.AssetConversionApi.get_reserves.args,
                    [200_000_000_000_000n, 20_000_000_000n],
                ),
            },
            DryRunApi: {
                dry_run_call: read("dry_run_call", assetHub.apis.DryRunApi.dry_run_call.args, {
                    success: true,
                    value: {
                        execution_result: { success: true, value: {} },
                        emitted_events: [],
                        forwarded_xcms: opts.forwards
                            ? [[{ type: "V5", value: peopleDest(NETWORK) }, [opts.forwards]]]
                            : [],
                    },
                }),
            },
        },
    };
    const peopleApi = {
        apis: {
            DryRunApi: {
                dry_run_xcm: read("People dry_run_xcm", people.apis.DryRunApi.dry_run_xcm.args, {
                    success: true,
                    value: {
                        execution_result: { type: "Complete", value: { used: {} } },
                        emitted_events: [
                            {
                                type: "Assets",
                                value: {
                                    type: "Deposited",
                                    value: { who: ACCOUNT, amount: opts.lands ?? 0n },
                                },
                            },
                        ],
                    },
                }),
            },
        },
    };
    const chain = { assetHub: api as never, individuality: peopleApi as never };
    return { chain, readings };
}

/** Every call made is one of `calls`, each was made, and each reads back as it was sent. */
function expectReadAsSent(readings: Reading[], calls: string[]) {
    expect([...new Set(readings.map(({ call }) => call))].sort()).toEqual([...calls].sort());
    for (const { call, sent, read } of readings) {
        expect({ call, args: read }).toEqual({ call, args: sent });
    }
}

const PRICING = ["query_xcm_weight", "query_weight_to_asset_fee", "query_delivery_fees"];
const landing = { network: NETWORK, beneficiaryHex: BENEFICIARY_HEX, feePayer: FEE_PAYER };

describe("the reading", () => {
    const mint = {
        internal_asset: NETWORK.cash.location,
        external_asset: USDT,
        external_amount: 5_125_629n,
        max_fee: 5_000,
    };

    it("catches what an encoder lets through: a missing field, a surplus argument", () => {
        expect(readBack(assetHub.tx.Psm.mint, mint)).toEqual(mint);
        expect(readBack(assetHub.tx.Psm.mint, { ...mint, max_fee: undefined })).toEqual({
            ...mint,
            max_fee: 0,
        });
        const asset = { type: "V5", value: USDT };
        const weight = { ref_time: 1n, proof_size: 1n };
        expect(
            readBack(assetHub.apis.XcmPaymentApi.query_weight_to_asset_fee.args, [
                weight,
                asset,
                asset,
            ]),
        ).toEqual([weight, asset]);
    });

    it("catches a fixed-size value cut short, even where it ends the encoding", () => {
        const program = forwardedProgramStandIn(NETWORK, 5_100_000n, BENEFICIARY_HEX, "teleport");
        const origin = { type: "V5", value: peopleDest(NETWORK) };
        const args = people.apis.DryRunApi.dry_run_xcm.args;
        expect(readBack(args, [origin, program])).toEqual([origin, program]);

        expect(program.value.at(-1)).toEqual({ type: "SetTopic", value: `0x${"00".repeat(32)}` });
        const shortTopic = {
            ...program,
            value: [...program.value.slice(0, -1), { type: "SetTopic", value: "0x0000" }],
        };
        expect(readBack(args, [origin, shortTopic])).not.toEqual([origin, shortTopic]);
    });

    it("reports a variant the chain does not have", () => {
        const unknownAsset = { type: "V9", value: USDT };
        expect(
            readBack(assetHub.apis.XcmPaymentApi.query_weight_to_asset_fee.args, [
                { ref_time: 1n, proof_size: 1n },
                unknownAsset,
            ]),
        ).toMatch(/the codec refused it/);
    });

    it("reads the fee asset as the payment extension carries it: a location, not a versioned one", () => {
        const paid = { tip: 0n, asset_id: USDT };
        expect(readBack(feePayment, paid)).toEqual(paid);
        expect(readBack(feePayment, { tip: 0n, asset_id: { type: "V5", value: USDT } })).toMatch(
            /the codec refused it/,
        );
    });
});

describe.each(TRANSFERS)("what Asset Hub reads of a %s", (transfer) => {
    it("the pool tier fed with the native: the program, its fee reads and its dry run as the account", async () => {
        const { chain, readings } = chains();
        unwrapOk(
            await estimateFundingProgramFees({
                ...landing,
                chain,
                nativeBalance: 50_000_000_000n,
                minUnderlyingOut: 5_100_000n,
                remoteFeesCash: 100_000n,
                transfer,
                dryRunFrom: ACCOUNT,
            }),
        );
        expectReadAsSent(readings, [
            "PolkadotXcm.execute",
            ...PRICING,
            "dry_run_call",
            "ChargeAssetTxPayment",
        ]);
    });

    it.each([
        ["a local asset", USDT, "Assets.Asset"],
        ["a foreign asset", KSM, "ForeignAssets.Asset"],
    ])(
        "the pool tier fed with %s: the same, its min_balance from its own pallet and the dispatch fee paid and priced in it",
        async (_, asset, minBalanceRead) => {
            const { chain, readings } = chains();
            unwrapOk(
                await estimateAssetProgramFees({
                    ...landing,
                    chain,
                    asset,
                    depositAsset: 5_400_000n,
                    minNativeOut: 41_000_000_000n,
                    minUnderlyingOut: 5_100_000n,
                    remoteFeesCash: 300_000n,
                    transfer,
                    dryRunFrom: ACCOUNT,
                }),
            );
            expectReadAsSent(readings, [
                minBalanceRead,
                "PolkadotXcm.execute",
                ...PRICING,
                "get_reserves",
                "dry_run_call",
                "ChargeAssetTxPayment",
                "quote_price_tokens_for_exact_tokens",
            ]);
        },
    );

    it("the direct tier: the underlying sent as it is", async () => {
        const { chain, readings } = chains();
        unwrapOk(
            await estimateDirectProgramFees({
                ...landing,
                chain,
                depositUnderlying: 5_143_041n,
                remoteFeesCash: 50_000n,
                transfer,
                dryRunFrom: ACCOUNT,
            }),
        );
        expectReadAsSent(readings, [
            "Assets.Asset",
            "PolkadotXcm.execute",
            ...PRICING,
            "dry_run_call",
            "ChargeAssetTxPayment",
            "quote_price_tokens_for_exact_tokens",
        ]);
    });

    it("the PSM tier: the mint and the execute inside batch_all, priced and dry-run as one call", async () => {
        const { chain, readings } = chains();
        unwrapOk(
            await estimatePsmBatchFees({
                ...landing,
                chain,
                route: ROUTE,
                depositExternal: 5_300_000n,
                remoteFeesCash: 300_000n,
                transfer,
                dryRunFrom: ACCOUNT,
            }),
        );
        expectReadAsSent(readings, [
            "Assets.Asset",
            "Psm.mint",
            "PolkadotXcm.execute",
            "Utility.batch_all",
            ...PRICING,
            "dry_run_call",
            "ChargeAssetTxPayment",
            "quote_price_tokens_for_exact_tokens",
        ]);
    });
});

describe("what Asset Hub reads of a deposit and of the pool quotes", () => {
    it.each([
        ["the native", NATIVE, "System.Account"],
        ["a local asset", USDT, "Assets.Account"],
        ["a foreign asset", KSM, "ForeignAssets.Account"],
    ])(
        "the deposit in %s, read for the account from the asset's own pallet",
        async (_, asset, read) => {
            const { chain, readings } = chains();
            unwrapOk(await readDeposit(chain, asset, ACCOUNT, { at: "finalized" }));
            expectReadAsSent(readings, [read]);
        },
    );

    it("both pool quotes, each for a pair of locations and an amount", async () => {
        const { chain, readings } = chains();
        unwrapOk(await quoteExactIn(chain, USDT, NATIVE, 5_400_000n));
        unwrapOk(await quoteExactOut(chain, NATIVE, NETWORK.cash.location, 5_100_000n));
        expectReadAsSent(readings, [
            "quote_price_exact_tokens_for_tokens",
            "quote_price_tokens_for_exact_tokens",
        ]);
    });
});

describe("the claimer a program names", () => {
    it.each<[string, NetworkId]>([
        ["Kusama", { type: "Kusama", value: undefined }],
        ["a genesis hash", { type: "ByGenesis", value: `0x${"0c".repeat(32)}` as SizedHex<32> }],
    ])(
        "reads as sent when People's network is %s, a form Paseo's does not take",
        async (_, relayNetwork) => {
            const client = connectedTo(ASSET_HUB_GENESIS, peopleUnder(relayNetwork));
            const network = unwrapOk(await conversionNetwork(client, PASEO));
            const { chain, readings } = chains();
            unwrapOk(
                await estimateFundingProgramFees({
                    ...landing,
                    network,
                    chain,
                    nativeBalance: 50_000_000_000n,
                    minUnderlyingOut: 5_100_000n,
                    remoteFeesCash: 100_000n,
                    transfer: "teleport",
                    dryRunFrom: ACCOUNT,
                }),
            );
            expectReadAsSent(readings, [
                "PolkadotXcm.execute",
                ...PRICING,
                "dry_run_call",
                "ChargeAssetTxPayment",
            ]);
        },
    );
});

describe.each(TRANSFERS)("what People reads of a %s", (transfer) => {
    const forwards = forwardedProgramStandIn(NETWORK, 5_100_000n, BENEFICIARY_HEX, transfer);
    // The stand-in receives the amount twice: the fee earmark and the transfer.
    const landed = { landed: 5_050_000n, received: 2n * 5_100_000n };

    it("the program Asset Hub forwards, dry-run as Asset Hub after the execute's own dry run", async () => {
        const { chain, readings } = chains({ forwards, lands: landed.landed });
        const execArgs = buildFundingProgram({
            network: NETWORK,
            beneficiaryHex: BENEFICIARY_HEX,
            withdrawNative: 50_000_000_000n,
            payFeesNative: 2_000_000_000n,
            minUnderlyingOut: 5_100_000n,
            remoteFeesCash: 100_000n,
            transfer,
        });
        const run = await dryRunFundingProgram({
            chain,
            network: NETWORK,
            execArgs,
            from: ACCOUNT,
            beneficiaryHex: BENEFICIARY_HEX,
            mustLand: 5_000_000n,
        });
        expect(unwrapOk(run)).toEqual(landed);
        expectReadAsSent(readings, ["PolkadotXcm.execute", "dry_run_call", "People dry_run_xcm"]);
    });

    it("the same after the PSM batch's dry run", async () => {
        const { chain, readings } = chains({ forwards, lands: landed.landed });
        const batch = buildPsmBatch(chain, {
            route: ROUTE,
            network: NETWORK,
            externalIn: 5_125_629n,
            cashMinted: 5_100_000n,
            feeAllowanceExternal: 12_345n,
            remoteFeesCash: 300_000n,
            beneficiaryHex: BENEFICIARY_HEX,
            transfer,
        });
        const run = await dryRunPsmBatch({
            chain,
            network: NETWORK,
            batch,
            from: ACCOUNT,
            beneficiaryHex: BENEFICIARY_HEX,
            mustLand: 5_000_000n,
        });
        expect(unwrapOk(run)).toEqual(landed);
        expectReadAsSent(readings, [
            "Psm.mint",
            "PolkadotXcm.execute",
            "Utility.batch_all",
            "dry_run_call",
            "People dry_run_xcm",
        ]);
    });

    it("the stand-in the destination fee is measured with", async () => {
        const { chain, readings } = chains({ lands: 2n * 5_100_000n - 43n });
        const fee = await estimateDestinationFeeCash({
            chain,
            network: NETWORK,
            beneficiaryHex: BENEFICIARY_HEX,
            amount: 5_100_000n,
            transfer,
        });
        expect(unwrapOk(fee)).toBe(48n);
        expectReadAsSent(readings, ["People dry_run_xcm"]);
    });
});
