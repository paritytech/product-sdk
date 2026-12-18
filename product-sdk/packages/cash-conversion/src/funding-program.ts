// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The funding program the account submits with PolkadotXcm.execute, and its fee
 * estimators.
 *
 * The pool tier's program withdraws the deposit's native, pays the XCM's own fees in native,
 * exchanges the rest for the underlying through the AssetConversion pool inside the holding, and
 * sends the result to the account's People address, by teleport or by reserve transfer as the
 * network's XCM trust allows (cash-transfer.ts). The underlying never touches the Asset Hub
 * account. The extrinsic is atomic: a failed exchange rolls the whole program back and the
 * deposit stays native, minus the dispatch fee.
 *
 * The PSM tier has a second shape (`buildPsmFundingProgram`): the CASH a Psm.mint has just paid
 * onto the account is withdrawn whole and sent, the XCM's own fees are paid in the external the
 * mint left on the account for them, and what the fees did not spend is deposited back there. No
 * exchange, since the mint did the conversion. It runs after the mint inside a Utility.batch_all
 * (psm-batch.ts), and the dry run below runs the whole batch.
 *
 * On the pool tier every fee allowance is exact. The unspent part of a PayFees allowance is not
 * returned, and a dispatch fee refund would land on an account already emptied below the
 * existential deposit, so both are sized to what the runtime charges: local execution from the
 * weighed message, delivery from the forwarded program, dispatch from the declared weight. A fee
 * that moves between the estimate and inclusion fails the program, and the next tick re-prices and
 * retries.
 *
 * The PSM tier cushions its fees with FEE_MARGIN_BPS instead, once and over all of them, because
 * the estimate is structurally short: the runtime prices delivery in the asset at what the native
 * sells for through the pool, while the program buys the native, so the quote is under the charge
 * by twice the pool's fee, 0.6%, and an exact allowance fails the transfer with NotHoldingFees.
 * The program ends with RefundSurplus and a DepositAsset to the account, since whatever is left in
 * the holding when a program ends is trapped, and the dry run refuses a program that would trap.
 * Paying the fees in the external rather than in the minted CASH keeps the mint at exactly the
 * target.
 *
 * The asset-fed pool tier has a third shape (`buildAssetFundingProgram`): the account holds an
 * asset with a native pool and no PSM to mint from, so the program exchanges it twice inside the
 * holding, asset to native and native to CASH, one hop each because the runtime's exchanger takes
 * a single pair, and then sends the CASH as the pool tier does. Its fees follow the PSM shape:
 * paid in the asset, cushioned once with FEE_MARGIN_BPS, the unspent part refunded to an account
 * kept alive by its min_balance. Its delivery fee is paid through the asset's pool after the first
 * exchange has moved it, so it is priced at the price that exchange leaves.
 *
 * The direct tier has a fourth shape (`buildDirectFundingProgram`): the account holds the
 * underlying itself, so the program moves it to People with no exchange and no mint. Its fees
 * follow the PSM shape too.
 *
 * The remote program names the account as the claimer of whatever it leaves in People's holding,
 * right after the origin is cleared. A deposit that fails there traps the CASH under the account's
 * own signed origin, which it claims back with claim_assets (trap.ts); without the hint the trap
 * would be keyed to Asset Hub's origin, for governance alone.
 *
 * Before the program is paid for, both chains run it in a dry run: Asset Hub runs the call as the
 * account, People runs the program Asset Hub forwards. A program that would fail on either chain,
 * trap assets, or land short of the target is reported instead of submitted.
 */
import type { Result } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import {
    type AssetHubAssetReads,
    type AssetHubFeeQuotes,
    type Junction,
    type Location,
    NATIVE,
    priceNativeFeeIn,
    readMinBalance,
} from "./asset.js";
import type { CashTransfer } from "./cash-transfer.js";
import { describeDispatchError } from "./dispatch-error.js";
import {
    CashConversionError,
    DepositBelowFeesError,
    NoPoolPriceError,
    ProgramRejectedError,
    attempt,
} from "./errors.js";
import type { ConversionNetwork } from "./stack.js";
import {
    creditedTo,
    forwardedTo,
    siblingOrigin,
    signedOrigin,
    trappedIn,
    xcmErrorName,
} from "./xcm-dry-run.js";

/** A weight, as the runtime measures and charges it. */
export type Weight = { ref_time: bigint; proof_size: bigint };
/** An XCM instruction as plain data, which is how papi takes and returns one. */
export type Instruction = { type: string; value?: unknown };
/** A versioned XCM program as plain data. */
export type VersionedXcm = { type: string; value: Instruction[] };
/**
 * The arguments of PolkadotXcm.execute, as plain data. Hand them to the package's own functions,
 * which take an Asset Hub API typed by `AssetHubProgramApi`; the generated `XcmVersionedXcm`
 * type spells every instruction out and does not accept this shape directly.
 */
export type ExecuteArgs = { message: VersionedXcm; max_weight: Weight };
/** A decoded call, as a transaction carries it and Utility.batch_all takes it. */
export type Call = { type: string; value: { type: string; value: unknown } };
/** The arguments of Psm.mint. */
export type PsmMintArgs = {
    internal_asset: Location;
    external_asset: Location;
    external_amount: bigint;
    max_fee: number;
};
/** A versioned XCM value: a location, an asset id or an asset list. */
export type Versioned = { type: string; value: unknown };
type RuntimeResult<T> = { success: true; value: T } | { success: false; value: unknown };

/**
 * What a transaction says beyond its call, priced or submitted: the asset the dispatch fee is
 * charged in, the native when absent.
 */
export interface TxOptions {
    asset?: Location;
}

/** A transaction's outcome in a block it was found in. */
export interface Inclusion {
    txHash: string;
    /** Whether the dispatch succeeded. A failed one rolled back whole and still paid its fee. */
    ok: boolean;
    /** The events the transaction emitted, in order. */
    events: ReadonlyArray<{ type: string; value: { type: string; value?: unknown } }>;
    block: { hash: string; number: number };
    /** Why the dispatch failed, when `ok` is false. */
    dispatchError?: unknown;
}

/** What a watched submit reports, as papi does. Only the events that carry an outcome are spelt out. */
export type TxWatchEvent =
    | ({ type: "inBestBlock" | "finalized" } & Inclusion)
    | { type: "created" | "broadcasted" | "notInBestBlock"; txHash: string };

/** A submitted transaction being watched: the part of papi's observable that is used here. */
export interface TxWatch {
    subscribe(observer: {
        next(event: TxWatchEvent): void;
        error(error: unknown): void;
        complete(): void;
    }): { unsubscribe(): void };
}

/**
 * A transaction the runtime can price and take, with the call it carries. The fee is priced for a
 * transaction creator, as papi builds signed transactions: the account's own, or a fake one of
 * its key type, since the fee does not depend on the balance. A submit signs with the account's
 * own and broadcasts at every subscription.
 */
export interface ProgramTx {
    decodedCall: Call;
    getEstimatedFees(creator: CommonSignerTxCreator, options?: TxOptions): Promise<bigint>;
    createSubmitAndWatch(creator: CommonSignerTxCreator, options?: TxOptions): TxWatch;
}

/** What `DryRunApi.dry_run_call` reports about a call. */
export interface CallDryRun {
    execution_result:
        | { success: true; value: unknown }
        | { success: false; value: { error: unknown } };
    emitted_events: readonly unknown[];
    forwarded_xcms: ReadonlyArray<readonly [unknown, readonly unknown[]]>;
}

/** What `DryRunApi.dry_run_xcm` reports about a program a chain receives. */
export interface XcmDryRun {
    execution_result: { type: string; value?: unknown };
    emitted_events: readonly unknown[];
}

/**
 * The Asset Hub calls and reads a program is built, priced and dry-run with. A typed Asset Hub API
 * satisfies it; `chains.typecheck.ts` checks the descriptors do.
 */
export interface AssetHubProgramApi extends AssetHubAssetReads, AssetHubFeeQuotes {
    tx: {
        PolkadotXcm: { execute(args: ExecuteArgs): ProgramTx };
        Psm: { mint(args: PsmMintArgs): { decodedCall: Call } };
        Utility: { batch_all(args: { calls: Call[] }): ProgramTx };
    };
    apis: AssetHubFeeQuotes["apis"] & {
        AssetConversionApi: {
            /** What the pool of the two assets holds of each, in the order given. */
            get_reserves(first: Location, second: Location): Promise<readonly bigint[] | undefined>;
        };
        XcmPaymentApi: {
            query_xcm_weight(message: VersionedXcm): Promise<RuntimeResult<Weight>>;
            query_weight_to_asset_fee(
                weight: Weight,
                asset: Versioned,
            ): Promise<RuntimeResult<bigint>>;
            query_delivery_fees(
                destination: Versioned,
                message: unknown,
                asset: Versioned,
            ): Promise<RuntimeResult<unknown>>;
        };
        DryRunApi: {
            dry_run_call(
                origin: Versioned,
                call: unknown,
                resultXcmsVersion: number,
            ): Promise<RuntimeResult<CallDryRun>>;
        };
    };
}

/** The People dry run a program's landing is checked with. */
export interface PeopleProgramApi {
    apis: {
        DryRunApi: {
            dry_run_xcm(origin: Versioned, xcm: unknown): Promise<RuntimeResult<XcmDryRun>>;
        };
    };
}

/**
 * The weight ceiling a program declares before the runtime has weighed it: the estimators' first
 * probe, and a builder called without one. Its over-charge is refunded after the program has run,
 * on the pool tier fed with the native to an account emptied by then, so submit with the
 * estimator's weight.
 */
export const FUNDING_PROGRAM_MAX_WEIGHT: Weight = {
    ref_time: 8_000_000_000n,
    proof_size: 400_000n,
};

/**
 * Headroom over a measured fee before it is carried as an allowance, in basis points. About 17
 * times the 0.6% by which the delivery quote under-reports the charge (see the header), so it also
 * absorbs the pool moving between the quote and inclusion, and small enough that the refund it
 * produces is dust. The PSM tier applies it once, over its fees as a whole; the destination fee
 * carries it too.
 */
export const FEE_MARGIN_BPS = 1_000n;

/** `fee` plus FEE_MARGIN_BPS of it, rounded up, so a one-unit fee still gains a unit. */
export function withFeeMargin(fee: bigint): bigint {
    return fee + (fee * FEE_MARGIN_BPS + 9_999n) / 10_000n;
}

/**
 * What a deposit leaves to convert once the dispatch fee is charged and `heldBack` stays out of
 * the conversion: an asset's min_balance, which keeps the account alive, with the allowance for
 * the program's own fees. Throws `DepositBelowFeesError`, named by `what`, when that is nothing.
 *
 * With `needed`, the dispatch fee's margin stays out as well while the rest still covers it. The
 * fee is priced at one block and charged at a later one, so a charge a little above the price is
 * paid from the margin and not from what keeps the account alive. A tighter deposit gives up as
 * much of the margin as `needed` takes, and never the priced fee.
 */
export function convertibleOf(args: {
    what: string;
    deposit: bigint;
    dispatchFee: bigint;
    heldBack: bigint;
    /** What the target takes of the asset, where the fee's margin is to stay on the account. */
    needed?: bigint;
}): bigint {
    const afterFee = args.deposit - args.dispatchFee - args.heldBack;
    if (afterFee <= 0n) {
        const dispatch = args.dispatchFee === 0n ? "" : `the dispatch fee ${args.dispatchFee} and `;
        throw new DepositBelowFeesError(
            `${args.what}: ${args.deposit} does not cover ${dispatch}the ${args.heldBack} held back for fees`,
        );
    }
    if (args.needed === undefined) return afterFee;
    const afterMargin = args.deposit - withFeeMargin(args.dispatchFee) - args.heldBack;
    if (afterMargin >= args.needed) return afterMargin;
    return afterFee < args.needed ? afterFee : args.needed;
}

type Fungible = { id: Location; fun: { type: "Fungible"; value: bigint } };

const fungible = (id: Location, value: bigint): Fungible => ({
    id,
    fun: { type: "Fungible", value },
});
const native = (value: bigint): Fungible => fungible(NATIVE, value);

/**
 * XCM v5's Junction variants in declaration order, which is what the runtime's `Ord` compares
 * before the value.
 */
const JUNCTION_ORDER = [
    "Parachain",
    "AccountId32",
    "AccountIndex64",
    "AccountKey20",
    "PalletInstance",
    "GeneralIndex",
    "GeneralKey",
    "OnlyChild",
    "Plurality",
    "GlobalConsensus",
];

const junctionsOf = (location: Location): Junction[] => {
    const { interior } = location;
    if (interior.type === "Here") return [];
    return interior.type === "X1" ? [interior.value] : [...interior.value];
};

/**
 * Two junctions of the same variant by their value, as `Ord` does for the variants whose payload
 * is a number. The programs sort asset lists whose junctions are all of that kind; any other
 * pairing is refused rather than ordered wrongly.
 */
function compareJunctionValues(a: Junction, b: Junction): number {
    const numeric = (junction: Junction): bigint | undefined =>
        typeof junction.value === "number" || typeof junction.value === "bigint"
            ? BigInt(junction.value)
            : undefined;
    const left = numeric(a);
    const right = numeric(b);
    if (left === undefined || right === undefined) {
        throw new CashConversionError(`cannot order two ${a.type} junctions by their value`);
    }
    return left === right ? 0 : left < right ? -1 : 1;
}

/**
 * `Location`'s `Ord`: parents, then the interior's arity (its variant), then each junction by
 * variant and value.
 */
function compareLocations(a: Location, b: Location): number {
    if (a.parents !== b.parents) return a.parents - b.parents;
    const left = junctionsOf(a);
    const right = junctionsOf(b);
    if (left.length !== right.length) return left.length - right.length;
    for (let i = 0; i < left.length; i += 1) {
        const x = left[i];
        const y = right[i];
        if (x.type !== y.type) {
            return JUNCTION_ORDER.indexOf(x.type) - JUNCTION_ORDER.indexOf(y.type);
        }
        const byValue = compareJunctionValues(x, y);
        if (byValue !== 0) return byValue;
    }
    return 0;
}

/**
 * An XCM `Assets` list in the order the runtime's codec insists on: sorted by id. An unsorted list
 * fails to decode and the whole call with it. Throws for two same-variant junctions whose payloads
 * are not numbers, which no program this package builds puts in one list: a caller's error, not a
 * chain's answer.
 */
export function sortedAssets<A extends { id: Location }>(assets: A[]): A[] {
    return [...assets].sort((a, b) => compareLocations(a.id, b.id));
}

const accountBeneficiary = (beneficiaryHex: string) => ({
    parents: 0,
    interior: {
        type: "X1",
        // papi encodes fixed-size binaries from their hex-string form; a raw Uint8Array mis-encodes.
        value: { type: "AccountId32", value: { network: undefined, id: beneficiaryHex } },
    },
});

/**
 * A signed account as People names it: under the network its universal location starts with.
 * claim_assets looks a trap up by the claimant's own origin, so a claimer under another network,
 * or none, matches no signed account, and only Root could recover the trap.
 */
export const claimer = (hex: string, network: ConversionNetwork) => ({
    parents: 0,
    interior: {
        type: "X1",
        value: { type: "AccountId32", value: { network: network.relayNetwork, id: hex } },
    },
});

/** Names `hex` as the claimer of whatever the program leaves in the holding. */
const assetClaimerHint = (hex: string, network: ConversionNetwork): Instruction => ({
    type: "SetHints",
    value: { hints: [{ type: "AssetClaimer", value: { location: claimer(hex, network) } }] },
});

/** People as Asset Hub names it: a sibling parachain. */
export const peopleDest = (network: ConversionNetwork): Location => ({
    parents: 1,
    interior: { type: "X1", value: { type: "Parachain", value: network.people.paraId } },
});

const refundToAccount = (beneficiaryHex: string): Instruction => ({
    type: "DepositAsset",
    value: {
        assets: { type: "Wild", value: { type: "AllCounted", value: 1 } },
        beneficiary: accountBeneficiary(beneficiaryHex),
    },
});

/**
 * The destination fee allowance: the sized over-buy, or 1% of the target when that is more. The
 * remote RefundSurplus returns the unused part. An allowance People finds too small stops the
 * forwarded program at its PayFees, before the transfer is received: the allowance alone is
 * trapped, under Asset Hub's origin, and the CASH sent is credited to no one, so no claim by the
 * account takes it back.
 */
export function destinationEarmark(underlyingOut: bigint, remoteFeeBuffer: bigint): bigint {
    const onePercent = underlyingOut / 100n;
    const floor = onePercent > remoteFeeBuffer ? onePercent : remoteFeeBuffer;
    return floor > 0n ? floor : 1n;
}

/** What every program shape ends with: the CASH to People, then the earmark and the refund. */
type Landing = {
    /** Destination fee allowance in CASH. */
    remoteFeesCash: bigint;
    /**
     * The public key, as hex, of the account that signs the program on Asset Hub. The CASH lands
     * on it on People, where the program names it the claimer of what a failed deposit leaves in
     * the holding, and a program that refunds unspent fees refunds them to it on Asset Hub. It
     * must be the signer's own key.
     */
    beneficiaryHex: string;
    network: ConversionNetwork;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
};

/**
 * The funding program: native in, underlying landed on the account's People address, every Asset
 * Hub fee paid in native before the exchange.
 */
export function buildFundingProgram(
    args: Landing & {
        /** Native withdrawn into the holding: the balance minus the dispatch fee. */
        withdrawNative: bigint;
        /** Local execution plus delivery, in native. */
        payFeesNative: bigint;
        /**
         * The least underlying the exchange may return. Everything withdrawn above the fee allowance
         * is given, and anything above this floor lands as extra underlying.
         */
        minUnderlyingOut: bigint;
        /** The declared weight ceiling. Defaults to FUNDING_PROGRAM_MAX_WEIGHT. */
        maxWeight?: Weight;
    },
): ExecuteArgs {
    const cash = (value: bigint) => fungible(args.network.cash.location, value);
    return {
        message: {
            type: "V5",
            value: [
                { type: "WithdrawAsset", value: [native(args.withdrawNative)] },
                { type: "PayFees", value: { asset: native(args.payFeesNative) } },
                {
                    type: "ExchangeAsset",
                    value: {
                        give: {
                            type: "Definite",
                            value: [native(args.withdrawNative - args.payFeesNative)],
                        },
                        want: [cash(args.minUnderlyingOut)],
                        // Give all of `give`, receive as much as the pool returns, at least `want`.
                        maximal: true,
                    },
                },
                holdingToPeople(cash(args.remoteFeesCash), args),
            ],
        },
        max_weight: args.maxWeight ?? FUNDING_PROGRAM_MAX_WEIGHT,
    };
}

/**
 * The PSM tier's program: the CASH the mint before it in the batch paid onto the account in, the
 * same CASH landed on the account's People address, every Asset Hub fee paid in the external the
 * mint left on the account, and the unspent part of that allowance back on the account.
 *
 * The refund comes AFTER the transfer: delivery is charged from the fees register inside
 * InitiateTransfer, and a RefundSurplus before it would empty that register and leave delivery to
 * be taken from a holding the transfer has already sent. After RefundSurplus the holding is the
 * external alone, so the refund counts one asset rather than `Wild(All)`, which is weighed as
 * MaxAssetsIntoHolding deposits and costs twenty times the fee. The refund lands in an account the
 * batch keeps alive (psm-batch.ts), and a deposit into a live account has no minimum. Should the
 * transfer fail, nothing after it runs and batch_all reverts the mint.
 */
export function buildPsmFundingProgram(
    args: Landing & {
        /** CASH withdrawn into the holding: what the mint paid out. */
        withdrawCash: bigint;
        /**
         * The allowance for local execution plus delivery, in the external the account holds, with
         * FEE_MARGIN_BPS on top. Withdrawn beside the CASH and moved whole to the fees register.
         */
        localFees: { id: Location; amount: bigint };
        /** The declared weight ceiling. Defaults to FUNDING_PROGRAM_MAX_WEIGHT. */
        maxWeight?: Weight;
    },
): ExecuteArgs {
    const cash = (value: bigint) => fungible(args.network.cash.location, value);
    const fees = fungible(args.localFees.id, args.localFees.amount);
    return {
        message: {
            type: "V5",
            value: [
                { type: "WithdrawAsset", value: sortedAssets([fees, cash(args.withdrawCash)]) },
                { type: "PayFees", value: { asset: fees } },
                holdingToPeople(cash(args.remoteFeesCash), args),
                { type: "RefundSurplus" },
                refundToAccount(args.beneficiaryHex),
            ],
        },
        max_weight: args.maxWeight ?? FUNDING_PROGRAM_MAX_WEIGHT,
    };
}

/**
 * The asset-fed pool tier's program: the asset in, CASH landed on the account's People address,
 * every Asset Hub fee paid in the asset from an allowance the program refunds. Two exchanges, one
 * hop each since the runtime's exchanger takes a single pair: the asset for the native, then the
 * native for CASH. The second names the native and gives all of it. The refund comes after the
 * transfer and lands in an account its min_balance keeps alive.
 */
export function buildAssetFundingProgram(
    args: Landing & {
        /** The asset the account holds, which has a pool with the native. */
        asset: Location;
        /**
         * Asset withdrawn into the holding: the spend plus the fee allowance. The asset's
         * min_balance stays on the account.
         */
        withdrawAsset: bigint;
        /**
         * Local execution plus delivery, in the asset, with FEE_MARGIN_BPS on top. Moved whole to
         * the fees register.
         */
        payFeesAsset: bigint;
        /** The least native the first exchange may return: the quote less the slippage headroom. */
        minNativeOut: bigint;
        /**
         * The least CASH the second exchange may return: the requirement itself. Everything the
         * first exchange returned is given, and anything above this floor lands as extra CASH.
         */
        minUnderlyingOut: bigint;
        /** The declared weight ceiling: the weighed weight, never a fallback. */
        maxWeight: Weight;
    },
): ExecuteArgs {
    const asset = (value: bigint) => fungible(args.asset, value);
    const cash = (value: bigint) => fungible(args.network.cash.location, value);
    return {
        message: {
            type: "V5",
            value: [
                { type: "WithdrawAsset", value: [asset(args.withdrawAsset)] },
                { type: "PayFees", value: { asset: asset(args.payFeesAsset) } },
                {
                    type: "ExchangeAsset",
                    value: {
                        give: {
                            type: "Definite",
                            value: [asset(args.withdrawAsset - args.payFeesAsset)],
                        },
                        want: [native(args.minNativeOut)],
                        maximal: true,
                    },
                },
                {
                    type: "ExchangeAsset",
                    value: {
                        give: {
                            type: "Wild",
                            value: {
                                type: "AllOf",
                                value: { id: NATIVE, fun: { type: "Fungible", value: undefined } },
                            },
                        },
                        want: [cash(args.minUnderlyingOut)],
                        maximal: true,
                    },
                },
                holdingToPeople(cash(args.remoteFeesCash), args),
                { type: "RefundSurplus" },
                refundToAccount(args.beneficiaryHex),
            ],
        },
        max_weight: args.maxWeight,
    };
}

/**
 * The direct tier's program: the deposited underlying, landed on the account's People address as
 * it is, every Asset Hub fee paid in it from an allowance the program refunds. The PSM
 * shape without the mint before it: one asset in the holding and in the fees register alike, the
 * fees register filled first, so the transfer takes what the allowance leaves. The refund comes
 * after the transfer and lands in an account its min_balance keeps alive.
 */
export function buildDirectFundingProgram(
    args: Landing & {
        /**
         * Underlying withdrawn into the holding: what is sent plus the fee allowance. The asset's
         * min_balance stays on the account.
         */
        withdrawUnderlying: bigint;
        /**
         * Local execution plus delivery, in the underlying, with FEE_MARGIN_BPS on top. Moved whole
         * to the fees register.
         */
        payFeesUnderlying: bigint;
        /** The declared weight ceiling: the weighed weight, never a fallback. */
        maxWeight: Weight;
    },
): ExecuteArgs {
    const cash = (value: bigint) => fungible(args.network.cash.location, value);
    return {
        message: {
            type: "V5",
            value: [
                { type: "WithdrawAsset", value: [cash(args.withdrawUnderlying)] },
                { type: "PayFees", value: { asset: cash(args.payFeesUnderlying) } },
                holdingToPeople(cash(args.remoteFeesCash), args),
                { type: "RefundSurplus" },
                refundToAccount(args.beneficiaryHex),
            ],
        },
        max_weight: args.maxWeight,
    };
}

/**
 * The InitiateTransfer every shape carries: the holding's CASH sent to People by `transfer`,
 * `remoteFees` earmarked for the destination's execution, the account named as the claimer of
 * anything the program leaves in the holding there. The filter names the CASH. When the dispatch
 * fee leaves the account under min_balance, the withdrawal sweeps the rest of the fee asset into
 * the holding, where it sorts first, and People does not accept it.
 */
function holdingToPeople(remoteFees: Fungible, landing: Landing): Instruction {
    const kind = landing.transfer === "teleport" ? "Teleport" : "ReserveDeposit";
    const allCash = {
        type: "Wild",
        value: {
            type: "AllOf",
            value: { id: remoteFees.id, fun: { type: "Fungible", value: undefined } },
        },
    };
    return {
        type: "InitiateTransfer",
        value: {
            destination: peopleDest(landing.network),
            remote_fees: { type: kind, value: { type: "Definite", value: [remoteFees] } },
            preserve_origin: false,
            assets: [{ type: kind, value: allCash }],
            remote_xcm: [
                // The account is the claimer of whatever a failure past this point leaves in the
                // holding: the trap is keyed to its own signed origin, which claim_assets takes
                // back. Then return the unused destination allowance to the holding and sweep
                // everything to the account.
                assetClaimerHint(landing.beneficiaryHex, landing.network),
                { type: "RefundSurplus" },
                refundToAccount(landing.beneficiaryHex),
            ],
        },
    };
}

/**
 * A stand-in for the program People receives, with the CASH keyed as People keys it. Mirrors the
 * instruction list the runtime forwards for `transfer`, which is what its weight and delivery fee
 * depend on.
 */
export function forwardedProgramStandIn(
    network: ConversionNetwork,
    amount: bigint,
    beneficiaryHex: string,
    transfer: CashTransfer,
): VersionedXcm {
    const cash = (value: bigint) => fungible(network.cash.locationOnPeople, value);
    const received = transfer === "teleport" ? "ReceiveTeleportedAsset" : "ReserveAssetDeposited";
    return {
        type: "V5",
        value: [
            { type: received, value: [cash(amount)] },
            { type: "PayFees", value: { asset: cash(amount) } },
            { type: received, value: [cash(amount)] },
            { type: "ClearOrigin" },
            assetClaimerHint(beneficiaryHex, network),
            { type: "RefundSurplus" },
            refundToAccount(beneficiaryHex),
            { type: "SetTopic", value: `0x${"00".repeat(32)}` },
        ],
    };
}

/**
 * The real program People will receive, taken from a dry run of the actual call. Requires an
 * origin that already holds what the call withdraws. Null when the dry run does not produce it: a
 * runtime without the API, a read that does not answer, or a call that forwards nothing to People,
 * as one that fails before its send does.
 */
export async function realForwardedProgram(
    api: AssetHubProgramApi,
    call: Call,
    network: ConversionNetwork,
    from: string,
): Promise<unknown | null> {
    try {
        const run = await api.apis.DryRunApi.dry_run_call(signedOrigin(from), call, 5);
        return run.success ? forwardedTo(run.value, network.people.paraId) : null;
    } catch {
        return null;
    }
}

type PeopleDryRun = { landed: bigint; trapped: bigint } | { failed: string };

/**
 * What People does with `program` arriving from Asset Hub, without executing it for real: the
 * underlying credited to the beneficiary and anything the program would trap. `failed` carries the
 * reason when People will not run the program or the program does not complete.
 */
async function dryRunOnPeople(args: {
    peopleApi: PeopleProgramApi;
    network: ConversionNetwork;
    program: unknown;
    beneficiaryHex: string;
}): Promise<PeopleDryRun> {
    const run = await args.peopleApi.apis.DryRunApi.dry_run_xcm(
        siblingOrigin(args.network.assetHub.paraId),
        args.program,
    );
    if (!run.success) return { failed: "People would not dry-run the forwarded program" };
    const outcome = run.value.execution_result;
    if (outcome.type !== "Complete") {
        return { failed: `the forwarded program fails on People with ${xcmErrorName(outcome)}` };
    }
    const events = run.value.emitted_events;
    return { landed: creditedTo(events, args.beneficiaryHex, "asset"), trapped: trappedIn(events) };
}

/**
 * What a pre-submit dry run saw on People: the underlying the forwarded program receives, fee
 * earmark included, and what reaches the beneficiary after People's charge.
 */
export interface DryRunLanding {
    landed: bigint;
    received: bigint;
}

/**
 * Runs the funding program on both chains without submitting it: the call on Asset Hub as the
 * account, then the program Asset Hub forwards on People as Asset Hub. Fails with the reason when
 * either chain fails the program or would trap assets, or when less than `mustLand` would reach
 * the beneficiary. A rejection by Asset Hub is a `ProgramRejectedError`, carrying the dispatch
 * error.
 */
export function dryRunFundingProgram(args: {
    chain: { assetHub: AssetHubProgramApi; individuality: PeopleProgramApi };
    network: ConversionNetwork;
    execArgs: ExecuteArgs;
    /**
     * The call to run: the bare execute of `execArgs` unless given. The PSM tier passes its
     * Utility.batch_all, so the mint runs too and a program that completes but misbehaves is
     * caught here, the one outcome batch_all does not revert.
     */
    call?: Call;
    /** The account's address: it signs the call and holds what it withdraws. */
    from: string;
    /** The same account's public key, as hex. */
    beneficiaryHex: string;
    /** The least underlying that must reach the beneficiary. */
    mustLand: bigint;
}): Promise<Result<DryRunLanding, CashConversionError>> {
    return attempt(async () => {
        const assetHub = args.chain.assetHub;
        const call = args.call ?? assetHub.tx.PolkadotXcm.execute(args.execArgs).decodedCall;
        const run = await assetHub.apis.DryRunApi.dry_run_call(signedOrigin(args.from), call, 5);
        if (!run.success) {
            const reason = (run.value as { type?: string }).type ?? "unknown";
            throw new CashConversionError(
                `not submitted: Asset Hub would not dry-run the call (${reason})`,
            );
        }
        const effects = run.value;
        if (!effects.execution_result.success) {
            const { error } = effects.execution_result.value;
            throw new ProgramRejectedError(error, describeDispatchError(error, args.execArgs));
        }
        const trappedOnAssetHub = trappedIn(effects.emitted_events);
        if (trappedOnAssetHub > 0n) {
            throw new CashConversionError(
                `not submitted: the program would trap ${trappedOnAssetHub} on Asset Hub`,
            );
        }
        const forwarded = forwardedTo(effects, args.network.people.paraId);
        if (forwarded === null) {
            throw new CashConversionError("not submitted: Asset Hub forwards nothing to People");
        }
        const landing = await dryRunOnPeople({
            peopleApi: args.chain.individuality,
            network: args.network,
            program: forwarded,
            beneficiaryHex: args.beneficiaryHex,
        });
        if ("failed" in landing) throw new CashConversionError(`not submitted: ${landing.failed}`);
        if (landing.trapped > 0n) {
            throw new CashConversionError(
                `not submitted: the program would trap ${landing.trapped} on People`,
            );
        }
        if (landing.landed < args.mustLand) {
            throw new CashConversionError(
                `not submitted: only ${landing.landed} of ${args.mustLand} underlying would reach the beneficiary on People`,
            );
        }
        return { landed: landing.landed, received: receivedIn(forwarded) };
    });
}

/**
 * The underlying a forwarded program receives on People: every fungible amount its receive
 * instructions carry, the fee earmark and the transfer alike.
 */
export function receivedIn(program: unknown): bigint {
    const instructions = (program as { value?: unknown }).value;
    if (!Array.isArray(instructions)) return 0n;
    let total = 0n;
    for (const instruction of instructions as Instruction[]) {
        if (
            instruction.type !== "ReceiveTeleportedAsset" &&
            instruction.type !== "ReserveAssetDeposited"
        ) {
            continue;
        }
        for (const asset of instruction.value as Array<{
            fun?: { type?: string; value?: bigint };
        }>) {
            if (asset.fun?.type === "Fungible") total += BigInt(asset.fun.value ?? 0n);
        }
    }
    return total;
}

/** The pool tier's costs, all native. */
export interface FundingProgramFees {
    /** Local XCM execution fee, native. */
    localNative: bigint;
    /** Delivery fee for the forwarded program, native. */
    deliveryNative: bigint;
    /** What to pass as `payFeesNative`: local plus delivery, exactly. */
    payFeesNative: bigint;
    /** The execute() dispatch fee, native. Subtract it from the balance to get `withdrawNative`. */
    dispatchNative: bigint;
    /** The weighed weight, declared as the execute() ceiling. */
    maxWeight: Weight;
}

const versioned = (value: unknown): Versioned => ({ type: "V5", value });

/** The weight of `message` and the fee for it in `asset`, as the runtime measures them. */
export async function weighAndPrice(
    api: AssetHubProgramApi,
    message: VersionedXcm,
    asset: Location,
    what: string,
): Promise<{ maxWeight: Weight; localFee: bigint }> {
    const weight = await api.apis.XcmPaymentApi.query_xcm_weight(message);
    if (!weight.success) throw new CashConversionError(`${what}: the runtime would not weigh it`);
    const localFee = await api.apis.XcmPaymentApi.query_weight_to_asset_fee(
        weight.value,
        versioned(asset),
    );
    if (!localFee.success) throw new CashConversionError(`${what}: local fee unavailable`);
    const { ref_time, proof_size } = weight.value;
    return { maxWeight: { ref_time, proof_size }, localFee: localFee.value };
}

/** The delivery fee to People for `forwarded`, in `asset`. */
export async function priceDelivery(
    api: AssetHubProgramApi,
    network: ConversionNetwork,
    forwarded: unknown,
    asset: Location,
    what: string,
): Promise<bigint> {
    const fee = await api.apis.XcmPaymentApi.query_delivery_fees(
        versioned(peopleDest(network)),
        forwarded,
        versioned(asset),
    );
    if (!fee.success) throw new CashConversionError(`${what}: delivery fee unavailable`);
    return extractFungibleAmount(fee.value);
}

/**
 * Every native cost of the pool tier's program, measured against the message itself. Fails when
 * the runtime declines a read, and with `DepositBelowFeesError` when the native does not cover
 * the program's own fees.
 */
export function estimateFundingProgramFees(args: {
    chain: { assetHub: AssetHubProgramApi };
    network: ConversionNetwork;
    beneficiaryHex: string;
    /**
     * The native the program will withdraw, at its real magnitude: the dispatch fee has a per-byte
     * component and compact-encoded amounts change length with magnitude.
     */
    nativeBalance: bigint;
    /** The exchange floor the program will carry, for the same reason. */
    minUnderlyingOut: bigint;
    /** The destination fee allowance the program will carry, for the same reason. */
    remoteFeesCash: bigint;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
    /**
     * The creator the dispatch fee is priced for: the account's own, or a fake one of its key
     * type. The fee does not depend on the balance.
     */
    feePayer: CommonSignerTxCreator;
    /**
     * The account, once it holds the native. The delivery fee is then priced from the real
     * forwarded program instead of the stand-in.
     */
    dryRunFrom?: string;
}): Promise<Result<FundingProgramFees, CashConversionError>> {
    const what = "funding program fee estimate";
    const assetHub = args.chain.assetHub;
    return attempt(async () => {
        const probe = (payFeesNative: bigint, minUnderlyingOut: bigint, maxWeight?: Weight) =>
            buildFundingProgram({
                withdrawNative: args.nativeBalance,
                payFeesNative,
                minUnderlyingOut,
                remoteFeesCash: args.remoteFeesCash,
                beneficiaryHex: args.beneficiaryHex,
                network: args.network,
                transfer: args.transfer,
                maxWeight,
            });

        // Only the instruction list matters for the weight.
        const rough = probe(args.nativeBalance / 4n, args.minUnderlyingOut);
        const { maxWeight, localFee: localNative } = await weighAndPrice(
            assetHub,
            rough.message,
            NATIVE,
            what,
        );

        // The forwarded program sets the delivery fee through its size. The dry run charges no
        // dispatch fee and must reach the send, so it runs with the whole balance and no exchange
        // floor.
        const forwarded =
            (args.dryRunFrom === undefined
                ? null
                : await realForwardedProgram(
                      assetHub,
                      assetHub.tx.PolkadotXcm.execute(probe(args.nativeBalance / 4n, 1n))
                          .decodedCall,
                      args.network,
                      args.dryRunFrom,
                  )) ??
            forwardedProgramStandIn(
                args.network,
                args.minUnderlyingOut,
                args.beneficiaryHex,
                args.transfer,
            );
        const deliveryNative = await priceDelivery(assetHub, args.network, forwarded, NATIVE, what);
        const payFeesNative = localNative + deliveryNative;
        if (payFeesNative >= args.nativeBalance) {
            throw new DepositBelowFeesError(
                `${what}: ${args.nativeBalance} native does not cover the program's own fees ${payFeesNative}`,
            );
        }

        // Price the dispatch against a call carrying the final amounts and the declared weight, so
        // the charge it predicts is the charge the submitted call pays.
        const dispatchNative = await assetHub.tx.PolkadotXcm.execute(
            probe(payFeesNative, args.minUnderlyingOut, maxWeight),
        ).getEstimatedFees(args.feePayer);

        return { localNative, deliveryNative, payFeesNative, dispatchNative, maxWeight };
    });
}

/**
 * Every cost of a program the account pays for in an asset other than the native, all in that
 * asset except the weighed dispatch. The PSM batch, the asset-fed pool program and the direct
 * program share the shape: the same fee asset, the same refund, the same min_balance kept on the
 * account.
 */
export interface AssetLegFees {
    /** Local XCM execution fee, in the asset. */
    localExternal: bigint;
    /**
     * Delivery fee for the forwarded program, in the asset. Only the asset-fed pool tier prices it
     * after its own exchange; the other tiers take the runtime's figure.
     */
    deliveryExternal: bigint;
    /** The allowance the program carries: the XCM's own fees with the cushion on top. */
    feeAllowanceExternal: bigint;
    /** The asset's `min_balance`, as Asset Hub has it: what the account must keep to stay alive. */
    minBalanceExternal: bigint;
    /**
     * Kept out of the conversion beside the dispatch fee: `minBalanceExternal` plus
     * `feeAllowanceExternal`. The min_balance stays on the account; so does the unspent allowance.
     */
    heldBackExternal: bigint;
    /** The dispatch fee as the runtime weighs it, native. */
    dispatchNative: bigint;
    /**
     * The dispatch fee as ChargeAssetTxPayment charges it: the asset its pool takes for
     * `dispatchNative`. Keep this much of the balance out of the conversion. The fee is taken before
     * the program runs and the unused part comes back after it.
     */
    dispatchExternal: bigint;
    /** The weighed weight, declared as the execute() ceiling. */
    maxWeight: Weight;
}

/**
 * The dispatch fee of `tx` in `asset`: the native fee for the declared weight and the transaction's
 * length, then the asset the pool takes for it. Priced on the transaction itself, since the fee
 * grows with its length.
 */
export function priceDispatchFee(
    chain: { assetHub: AssetHubFeeQuotes },
    tx: Pick<ProgramTx, "getEstimatedFees">,
    feePayer: CommonSignerTxCreator,
    asset: Location,
): Promise<Result<{ dispatchNative: bigint; dispatchExternal: bigint }, CashConversionError>> {
    return attempt(async () => {
        const dispatchNative = await tx.getEstimatedFees(feePayer, { asset });
        const dispatchExternal = await priceNativeFeeIn(chain, asset, dispatchNative);
        if (!dispatchExternal.ok) throw dispatchExternal.error;
        return { dispatchNative, dispatchExternal: dispatchExternal.value };
    });
}

/**
 * A failed `priceDispatchFee` as an estimator reports it: named by `what`, and still a
 * `NoPoolPriceError` when the pool gave no price, so a caller can tell that from a failed read.
 */
export function unpricedDispatch(what: string, error: CashConversionError): CashConversionError {
    const Reported = error instanceof NoPoolPriceError ? NoPoolPriceError : CashConversionError;
    return new Reported(`${what}: ${error.message}`, { cause: error });
}

/** The min_balance of `asset`, as the fee estimators need it, or the error that stops them. */
export async function minBalanceOf(
    api: AssetHubAssetReads,
    asset: Location,
    what: string,
): Promise<bigint> {
    const minBalance = await readMinBalance({ assetHub: api }, asset);
    if (!minBalance.ok) {
        throw new CashConversionError(`${what}: ${minBalance.error.message}`, {
            cause: minBalance.error,
        });
    }
    return minBalance.value;
}

/**
 * What `fee`, a native cost priced in an asset at a pool holding `reserve` of it, costs once
 * `spend` more of the asset is in the pool: ((reserve + spend) / reserve)² as much, rounded up.
 * `reserve` must be positive.
 */
export function pricedAfterSpend(fee: bigint, reserve: bigint, spend: bigint): bigint {
    const after = reserve + spend;
    return (fee * after * after + reserve * reserve - 1n) / (reserve * reserve);
}

/**
 * Every cost of the asset-fed pool tier's program, measured against the program itself: all in the
 * asset, the dispatch in the native as well. Fails when the runtime declines a read, with
 * `NoPoolPriceError` when no pool prices the dispatch fee in the asset or the asset's pool holds
 * no reserves, and with `DepositBelowFeesError` when the deposit does not cover what is held back.
 */
export function estimateAssetProgramFees(args: {
    chain: { assetHub: AssetHubProgramApi };
    network: ConversionNetwork;
    /** The asset the account holds and pays with, which has a pool with the native. */
    asset: Location;
    beneficiaryHex: string;
    /**
     * The asset the program is carved from, at its real magnitude: the dispatch fee has a per-byte
     * component and compact-encoded amounts change length with magnitude. The delivery fee is
     * priced for all of it going into the asset's pool, so a rough figure will not do.
     */
    depositAsset: bigint;
    /**
     * The native floor the first exchange will carry, at its real magnitude. The native the target
     * is quoted at serves.
     */
    minNativeOut: bigint;
    /** The CASH floor the program will carry, for the same reason. */
    minUnderlyingOut: bigint;
    /** The destination fee allowance the program will carry, for the same reason. */
    remoteFeesCash: bigint;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
    /**
     * The creator the dispatch fee is priced for: the account's own, or a fake one of its key
     * type. The fee does not depend on the balance.
     */
    feePayer: CommonSignerTxCreator;
    /**
     * The account, once it holds the asset. The delivery fee is then priced from the real
     * forwarded program instead of the stand-in.
     */
    dryRunFrom?: string;
}): Promise<Result<AssetLegFees, CashConversionError>> {
    const what = "asset program fee estimate";
    const assetHub = args.chain.assetHub;
    return attempt(async () => {
        const minBalance = await minBalanceOf(assetHub, args.asset, what);
        // The program carved from the deposit with the allowance and the min_balance kept back,
        // and no dispatch fee, which is priced on this program below. Only the amounts' encoded
        // lengths matter to the fees read off it, and the dry run below needs floors the exchanges
        // cannot miss.
        const probe = (
            feeAllowance: bigint,
            floors: { native: bigint; cash: bigint },
            maxWeight: Weight,
        ) => {
            const spend = convertibleOf({
                what,
                deposit: args.depositAsset,
                dispatchFee: 0n,
                heldBack: minBalance + feeAllowance,
            });
            return buildAssetFundingProgram({
                asset: args.asset,
                withdrawAsset: spend + feeAllowance,
                payFeesAsset: feeAllowance,
                minNativeOut: floors.native,
                minUnderlyingOut: floors.cash,
                remoteFeesCash: args.remoteFeesCash,
                beneficiaryHex: args.beneficiaryHex,
                network: args.network,
                transfer: args.transfer,
                maxWeight,
            });
        };

        // Only the instruction list matters for the weight, and an allowance that clears, so a
        // quarter of the deposit. The placeholder ceiling is never dispatched.
        const noFloors = { native: 1n, cash: 1n };
        const rough = probe(args.depositAsset / 4n, noFloors, FUNDING_PROGRAM_MAX_WEIGHT);
        const { maxWeight, localFee: localExternal } = await weighAndPrice(
            assetHub,
            rough.message,
            args.asset,
            what,
        );

        // The forwarded program sets the delivery fee through its size. The real one comes from a
        // dry run of the program, which must reach the send: the whole balance less the fees, both
        // floors at one.
        const forwarded =
            (args.dryRunFrom === undefined
                ? null
                : await realForwardedProgram(
                      assetHub,
                      assetHub.tx.PolkadotXcm.execute(
                          probe(args.depositAsset / 4n, noFloors, maxWeight),
                      ).decodedCall,
                      args.network,
                      args.dryRunFrom,
                  )) ??
            forwardedProgramStandIn(
                args.network,
                args.minUnderlyingOut,
                args.beneficiaryHex,
                args.transfer,
            );
        // The runtime prices delivery at the pool as it stands. The program pays it after the
        // dispatch fee, the local fee and the exchange have put nearly the whole deposit into the
        // same pool.
        const [deliveryNow, reserves] = await Promise.all([
            priceDelivery(assetHub, args.network, forwarded, args.asset, what),
            assetHub.apis.AssetConversionApi.get_reserves(NATIVE, args.asset),
        ]);
        const assetReserve = reserves?.[1] ?? 0n;
        if (assetReserve === 0n) {
            throw new NoPoolPriceError(`${what}: the asset's pool holds no reserves`);
        }
        const deliveryExternal = pricedAfterSpend(deliveryNow, assetReserve, args.depositAsset);

        // Price the dispatch against the program carrying the final amounts and the declared
        // weight, so the charge it predicts is the charge the submitted call pays. The dispatch fee
        // itself is not yet known to keep out of the probe; a few thousand units do not change a
        // compact encoding's length. The submit prices the program it sends once more.
        const dispatch = await priceDispatchFee(
            args.chain,
            assetHub.tx.PolkadotXcm.execute(
                probe(
                    localExternal + deliveryExternal,
                    { native: args.minNativeOut, cash: args.minUnderlyingOut },
                    maxWeight,
                ),
            ),
            args.feePayer,
            args.asset,
        );
        if (!dispatch.ok) throw unpricedDispatch(what, dispatch.error);

        const feeAllowanceExternal = withFeeMargin(localExternal + deliveryExternal);
        return {
            localExternal,
            deliveryExternal,
            feeAllowanceExternal,
            minBalanceExternal: minBalance,
            heldBackExternal: minBalance + feeAllowanceExternal,
            dispatchNative: dispatch.value.dispatchNative,
            dispatchExternal: dispatch.value.dispatchExternal,
            maxWeight,
        };
    });
}

/**
 * Every cost of the direct tier's program, measured against the program itself: all in the
 * underlying, the dispatch in the native as well. Fails when the runtime declines a read, with
 * `NoPoolPriceError` when no pool prices the dispatch fee in the underlying, and with
 * `DepositBelowFeesError` when the deposit does not cover what is held back.
 */
export function estimateDirectProgramFees(args: {
    chain: { assetHub: AssetHubProgramApi };
    network: ConversionNetwork;
    beneficiaryHex: string;
    /**
     * The underlying the program is carved from, at its real magnitude: the dispatch fee has a
     * per-byte component and compact-encoded amounts change length with magnitude.
     */
    depositUnderlying: bigint;
    /** The destination fee allowance the program will carry, for the same reason. */
    remoteFeesCash: bigint;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
    /**
     * The creator the dispatch fee is priced for: the account's own, or a fake one of its key
     * type. The fee does not depend on the balance.
     */
    feePayer: CommonSignerTxCreator;
    /**
     * The account, once it holds the underlying. The delivery fee is then priced from the real
     * forwarded program instead of the stand-in.
     */
    dryRunFrom?: string;
}): Promise<Result<AssetLegFees, CashConversionError>> {
    const what = "direct program fee estimate";
    const assetHub = args.chain.assetHub;
    return attempt(async () => {
        const underlying = args.network.cash.location;
        const minBalance = await minBalanceOf(assetHub, underlying, what);
        // The program carved from the deposit with the allowance and the min_balance kept back,
        // and no dispatch fee, which is priced on this program below. Only the amounts' encoded
        // lengths matter to the fees read off it.
        const probe = (feeAllowance: bigint, maxWeight: Weight) => {
            const send = convertibleOf({
                what,
                deposit: args.depositUnderlying,
                dispatchFee: 0n,
                heldBack: minBalance + feeAllowance,
            });
            return buildDirectFundingProgram({
                withdrawUnderlying: send + feeAllowance,
                payFeesUnderlying: feeAllowance,
                remoteFeesCash: args.remoteFeesCash,
                beneficiaryHex: args.beneficiaryHex,
                network: args.network,
                transfer: args.transfer,
                maxWeight,
            });
        };

        // Only the instruction list matters for the weight, and an allowance that clears, so a
        // quarter of the deposit. The placeholder ceiling is never dispatched.
        const rough = probe(args.depositUnderlying / 4n, FUNDING_PROGRAM_MAX_WEIGHT);
        const { maxWeight, localFee: localExternal } = await weighAndPrice(
            assetHub,
            rough.message,
            underlying,
            what,
        );

        // The forwarded program sets the delivery fee through its size. The real one comes from a
        // dry run of the program, which must reach the send: the whole balance less the fees.
        const forwarded =
            (args.dryRunFrom === undefined
                ? null
                : await realForwardedProgram(
                      assetHub,
                      assetHub.tx.PolkadotXcm.execute(probe(args.depositUnderlying / 4n, maxWeight))
                          .decodedCall,
                      args.network,
                      args.dryRunFrom,
                  )) ??
            forwardedProgramStandIn(
                args.network,
                args.depositUnderlying,
                args.beneficiaryHex,
                args.transfer,
            );
        const deliveryExternal = await priceDelivery(
            assetHub,
            args.network,
            forwarded,
            underlying,
            what,
        );

        // Price the dispatch against the program carrying the final amounts and the declared
        // weight, so the charge it predicts is the charge the submitted call pays. The dispatch fee
        // itself is not yet known to keep out of the probe; a few thousand units do not change a
        // compact encoding's length. The submit prices the program it sends once more.
        const dispatch = await priceDispatchFee(
            args.chain,
            assetHub.tx.PolkadotXcm.execute(probe(localExternal + deliveryExternal, maxWeight)),
            args.feePayer,
            underlying,
        );
        if (!dispatch.ok) throw unpricedDispatch(what, dispatch.error);

        const feeAllowanceExternal = withFeeMargin(localExternal + deliveryExternal);
        return {
            localExternal,
            deliveryExternal,
            feeAllowanceExternal,
            minBalanceExternal: minBalance,
            heldBackExternal: minBalance + feeAllowanceExternal,
            dispatchNative: dispatch.value.dispatchNative,
            dispatchExternal: dispatch.value.dispatchExternal,
            maxWeight,
        };
    });
}

/**
 * The destination's execution fee for the forwarded program, in the underlying, with
 * FEE_MARGIN_BPS on top so it is never a bare measurement. People runs the program in a dry run as
 * if Asset Hub had sent it, and the fee is whatever the amount sent loses before it reaches the
 * beneficiary. People cannot price a weight in the underlying directly, so this reads the charge
 * its fee logic actually makes. Fails when the dry run does not complete.
 */
export function estimateDestinationFeeCash(args: {
    chain: { individuality: PeopleProgramApi };
    network: ConversionNetwork;
    beneficiaryHex: string;
    /**
     * Representative underlying amount. The fee does not depend on it, but the deposit must clear
     * the asset's minimum balance for the dry run to complete.
     */
    amount: bigint;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
}): Promise<Result<bigint, CashConversionError>> {
    return attempt(async () => {
        const program = forwardedProgramStandIn(
            args.network,
            args.amount,
            args.beneficiaryHex,
            args.transfer,
        );
        const run = await dryRunOnPeople({
            peopleApi: args.chain.individuality,
            network: args.network,
            program,
            beneficiaryHex: args.beneficiaryHex,
        });
        if ("failed" in run)
            throw new CashConversionError(`destination fee estimate: ${run.failed}`);
        if (run.landed === 0n) {
            throw new CashConversionError(
                "destination fee estimate: nothing reached the beneficiary in the dry run",
            );
        }
        // The stand-in receives the amount twice and deposits what is left to the beneficiary.
        return withFeeMargin(2n * args.amount - run.landed);
    });
}

/** The fungible amount out of a VersionedAssets delivery-fee result (its single entry). */
export function extractFungibleAmount(versioned: unknown): bigint {
    const assets = (versioned as { value?: Array<{ fun?: { type?: string; value?: bigint } }> })
        .value;
    const first = Array.isArray(assets) ? assets[0] : undefined;
    return first?.fun?.type === "Fungible" ? BigInt(first.fun.value ?? 0n) : 0n;
}
