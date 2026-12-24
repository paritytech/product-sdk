// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Sizing: the deposit to ask for on a route so that a target of CASH lands, and what a deposit
 * that has already landed converts to. Every figure is a runtime read against the program the
 * deposit will go through, with no funds and no stand-in account. Nothing here falls back to a
 * fixed figure: a network's fees are its own, so a read that fails is a sizing that fails.
 *
 * The tiers' costs differ in composition, not just in value. On the pool tier fed with the native,
 * the deposit carries native on top of the pool's quote for the program's dispatch fee and its own
 * fees, and the conversion gate re-reads the pool each time. The ask carries the existential
 * deposit and one more dispatch fee besides, which the gate does not count: an account the chain
 * keeps open leaves the first behind (native-balance.ts). On the tiers paid in the deposit
 * asset, the PSM, the asset-fed pool and the direct tier, the dispatch fee and the program's fees
 * are charged in that asset, its min_balance stays on the account, and the deposit the gate waits
 * for is frozen when it is sized: the fees in it are priced through a pool, and re-pricing them
 * would move the bar under a deposit already sized against it.
 *
 * The destination's execution fee is the same on every tier: extra CASH sent along, read from a
 * dry run of the forwarded program on People, with the margin on top.
 */
import type { Result } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import {
    type AssetHubPoolQuotes,
    type Location,
    NATIVE,
    type ReadOptions,
    quoteExactIn,
    quoteExactOut,
} from "./asset.js";
import type { CashTransfer } from "./cash-transfer.js";
import {
    type CashConversionError,
    CashConversionInputError,
    DepositBelowFeesError,
    NoPoolPriceError,
    TargetBelowFeesError,
    attempt,
    okValue,
} from "./errors.js";
import {
    type AssetHubProgramApi,
    type AssetLegFees,
    type PeopleProgramApi,
    destinationEarmark,
    estimateAssetProgramFees,
    estimateDestinationFeeCash,
    estimateDirectProgramFees,
    estimateFundingProgramFees,
    withFeeMargin,
} from "./funding-program.js";
import type { ExistentialDepositRead } from "./native-balance.js";
import { estimatePsmBatchFees, psmMintOut, sizePsmMint } from "./psm-batch.js";
import { type ConversionRoute, type PsmRoute, isAssetPoolRoute } from "./route.js";
import type { ConversionNetwork } from "./stack.js";

/** `amount` plus `slippageBps` of it, rounded down: the headroom a deposit is asked with. */
export function withHeadroom(amount: bigint, slippageBps: bigint): bigint {
    return amount + (amount * slippageBps) / 10_000n;
}

/** `amount` less `slippageBps` of it, rounded down: what is promised of a pool's quote. */
const lessSlippage = (amount: bigint, slippageBps: bigint): bigint =>
    (amount * (10_000n - slippageBps)) / 10_000n;

type DepositFees = Pick<
    AssetLegFees,
    "dispatchExternal" | "localExternal" | "deliveryExternal" | "minBalanceExternal"
>;

/**
 * What a deposit is asked beyond what must reach the conversion: the asset's min_balance, which
 * stays on the account, and one cushion over every fee paid in the asset.
 */
const beyondSpend = (fees: DepositFees): bigint =>
    fees.minBalanceExternal +
    withFeeMargin(fees.dispatchExternal + fees.localExternal + fees.deliveryExternal);

/**
 * The deposit an account must hold so `spend` of the asset reaches the conversion: the
 * min_balance that stays on the account, and one cushion over every fee. The dispatch fee's share
 * of the cushion stays on the account while the rest still covers the target (`convertibleOf`),
 * so a deposit of this size still converts `spend` when the pool has moved against the dispatch
 * fee by up to the cushion.
 */
export function assetDepositNeeded(spend: bigint, fees: DepositFees): bigint {
    return spend + beyondSpend(fees);
}

/**
 * The external the PSM tier asks for so `cashOut` CASH is minted: the mint that pays out exactly
 * that, with what `assetDepositNeeded` adds to it.
 */
export function psmDepositNeeded(cashOut: bigint, route: PsmRoute, fees: DepositFees): bigint {
    return assetDepositNeeded(sizePsmMint(cashOut, route).externalIn, fees);
}

/**
 * The Asset Hub reads a sizing makes: the programs' own, both pool quotes, and the existential
 * deposit.
 */
export type SizingApi = AssetHubProgramApi & AssetHubPoolQuotes & ExistentialDepositRead;

/**
 * The plain two-hop quote for `cashOut`: the native that buys it, and the `asset` that buys that
 * native. No headroom: the asset-fed pool tier's gate compares the deposit against it. Fails with
 * `NoPoolPriceError` when either pool gives no price.
 */
export function quoteAssetForCash(
    chain: { assetHub: AssetHubPoolQuotes },
    network: ConversionNetwork,
    asset: Location,
    cashOut: bigint,
    options?: ReadOptions,
): Promise<Result<{ nativeIn: bigint; assetIn: bigint }, CashConversionError>> {
    return attempt(async () => {
        const cash = network.cash.location;
        const nativeIn = okValue(await quoteExactOut(chain, NATIVE, cash, cashOut, options));
        const assetIn = okValue(await quoteExactOut(chain, asset, NATIVE, nativeIn, options));
        return { nativeIn, assetIn };
    });
}

/**
 * What `assetIn` of `asset` buys through both pools right now: the native it buys, and the CASH
 * that native buys. Null when either pool gives no price.
 */
export function quoteCashForAsset(
    chain: { assetHub: AssetHubPoolQuotes },
    network: ConversionNetwork,
    asset: Location,
    assetIn: bigint,
    options?: ReadOptions,
): Promise<Result<{ nativeOut: bigint; cashOut: bigint } | null, CashConversionError>> {
    return attempt(async () => {
        const nativeOut = okValue(await quoteExactIn(chain, asset, NATIVE, assetIn, options));
        if (nativeOut === null) return null;
        const cashOut = okValue(
            await quoteExactIn(chain, NATIVE, network.cash.location, nativeOut, options),
        );
        return cashOut === null ? null : { nativeOut, cashOut };
    });
}

/** What a sizing reads through, the same for every tier. */
export interface SizingContext {
    /** People is read for the dry run that prices the destination's execution fee. */
    chain: { assetHub: SizingApi; individuality: PeopleProgramApi };
    network: ConversionNetwork;
    /** How the CASH moves to People, as `chooseCashTransfer` answered. */
    transfer: CashTransfer;
    /**
     * The creator dispatch fees are priced for: the account's own, or a fake one of its key type.
     * The fee does not depend on the balance.
     */
    feePayer: CommonSignerTxCreator;
}

/** What a conversion on the pool tier fed with the native is held to. Its fees are paid in the native. */
export interface NativeTerms {
    feesIn: "native";
    /**
     * Extra CASH sent along for People's execution fee: the measured charge with the margin. What
     * People does not take of it lands with the rest.
     */
    remoteFeeBuffer: bigint;
    /**
     * Native the deposit carries beyond the pool's quote, for the program's dispatch fee and its
     * own fees, both as measured. The conversion gate adds it to the pool's live quote. The fees
     * are paid in the native itself, so no pool's price moves them. One that rises is covered by
     * the room `slippageBps` gives on the quote, and by what the account does not need of the
     * existential deposit and the dispatch fee `askedDeposit` carries on top.
     */
    keepNativeForFees: bigint;
}

/** What a conversion on a tier paid in the deposit asset is held to: the PSM, the asset-fed pool, the direct tier. */
export interface AssetTerms {
    feesIn: "asset";
    /** As on `NativeTerms`. */
    remoteFeeBuffer: bigint;
    /** The deposit the conversion gate waits for, frozen when it is sized or priced. */
    quotedDeposit: bigint;
}

/** The figures a conversion is held to, the same whether a deposit was sized or has landed. */
export type ConversionTerms = NativeTerms | AssetTerms;

/** The sizing of the pool tier fed with the native. */
export interface NativeSizing extends NativeTerms {
    /**
     * The deposit to ask for: the pool's quote with the headroom, the fee native, and
     * what an account the chain keeps open needs on top, the existential deposit and one more
     * dispatch fee. The conversion gate counts none of that last part.
     */
    askedDeposit: bigint;
}

/** The sizing of the tiers whose fees are paid in the deposit asset. */
export interface AssetSizing extends AssetTerms {
    /**
     * The deposit to ask for. On the asset-fed pool tier it carries the headroom over
     * `quotedDeposit`, which is the plain two-hop quote with the fees; on the PSM and direct tiers,
     * whose rate does not move, the two are the same.
     */
    askedDeposit: bigint;
    /** The dispatch fee, in the deposit asset, charged before the program runs. */
    dispatchFee: bigint;
    /**
     * What the program keeps out of the conversion, in the deposit asset: the asset's min_balance,
     * which stays on the account, and the allowance for its own fees, the unspent part of which
     * comes back to the account.
     */
    heldBack: bigint;
}

/** The sizing of a deposit on a route: the native tier's figures, or an asset tier's. */
export type FundingSizing = NativeSizing | AssetSizing;

/** A throwaway beneficiary for the fee reads. No fee depends on it. */
const NO_ONE = `0x${"00".repeat(32)}`;

/** The destination's execution fee in CASH for a transfer of about `amount`, with the margin. */
async function destinationFee(context: SizingContext, amount: bigint): Promise<bigint> {
    return okValue(
        await estimateDestinationFeeCash({
            chain: context.chain,
            network: context.network,
            beneficiaryHex: NO_ONE,
            amount,
            transfer: context.transfer,
        }),
    );
}

const assetSizing = (
    remoteFeeBuffer: bigint,
    fees: AssetLegFees,
    quotedDeposit: bigint,
    askedDeposit: bigint,
): AssetSizing => ({
    feesIn: "asset",
    remoteFeeBuffer,
    quotedDeposit,
    askedDeposit,
    dispatchFee: fees.dispatchExternal,
    heldBack: fees.heldBackExternal,
});

/**
 * The fees an estimator measured with a probe carved from what `target` needs. A probe under its
 * own fees is a target too small to size.
 */
function feesProbedFor<Fees>(target: bigint, estimate: Result<Fees, CashConversionError>): Fees {
    if (!estimate.ok && estimate.error instanceof DepositBelowFeesError) {
        throw new TargetBelowFeesError(
            `a target of ${target} does not cover what its program keeps back for its own fees`,
            { cause: estimate.error },
        );
    }
    return okValue(estimate);
}

/**
 * The deposit `route` asks for so that `target` CASH reaches the account on People, with the
 * figures the conversion is then held to. Every fee probe carries the amounts a real deposit
 * would, so the dispatch fee it measures is the submitted call's. Fails when a read fails, with
 * `NoPoolPriceError` when a pool gives no price, and with `TargetBelowFeesError` when the probe,
 * which is carved from what must reach the conversion and not from the deposit asked, does not
 * cover the program's own fees.
 */
export function sizeFunding(
    args: SizingContext & {
        route: ConversionRoute;
        /** The CASH that must reach the account on People, above zero. */
        target: bigint;
        /**
         * Headroom the deposit is asked above the pool's live quote, in basis points. Applied once,
         * here: the conversion gate checks the plain quote, so this is how far the pool may move
         * against the deposit between sizing and converting before it stops clearing the gate.
         * The surplus is converted with the rest, so what lands is never less than the target and
         * can be up to this much more. Pool tiers only: the PSM's rate does not move. On the tier
         * fed with the native it is the slack over the program's fees as well, which that tier
         * asks as measured: at zero, a fee that has risen is covered only by what the account
         * does not need of the existential deposit and the dispatch fee the ask carries on top.
         */
        slippageBps: bigint;
    },
): Promise<Result<FundingSizing, CashConversionError>> {
    return attempt(async () => {
        const { chain, network, route, transfer, feePayer, slippageBps } = args;
        if (args.target <= 0n) {
            throw new CashConversionInputError(`a target of ${args.target} is not above zero`);
        }
        if (slippageBps < 0n) {
            throw new CashConversionInputError(
                `a headroom of ${slippageBps} basis points is below zero`,
            );
        }
        const remoteFeeBuffer = await destinationFee(args, args.target);
        const buyTarget = args.target + remoteFeeBuffer;
        const probe = {
            chain,
            network,
            beneficiaryHex: NO_ONE,
            remoteFeesCash: destinationEarmark(buyTarget, remoteFeeBuffer),
            transfer,
            feePayer,
        };

        if (route.tier === "direct") {
            const fees = feesProbedFor(
                args.target,
                await estimateDirectProgramFees({ ...probe, depositUnderlying: buyTarget }),
            );
            const quotedDeposit = assetDepositNeeded(buyTarget, fees);
            return assetSizing(remoteFeeBuffer, fees, quotedDeposit, quotedDeposit);
        }

        if (route.tier === "psm") {
            const fees = feesProbedFor(
                args.target,
                await estimatePsmBatchFees({
                    ...probe,
                    route,
                    depositExternal: sizePsmMint(buyTarget, route).externalIn,
                }),
            );
            const quotedDeposit = psmDepositNeeded(buyTarget, route, fees);
            return assetSizing(remoteFeeBuffer, fees, quotedDeposit, quotedDeposit);
        }

        if (isAssetPoolRoute(route)) {
            // The plain two-hop quote is the gate; the ask carries the headroom once, on the asset.
            const { nativeIn, assetIn } = okValue(
                await quoteAssetForCash(chain, network, route.external, buyTarget),
            );
            const assetInMax = withHeadroom(assetIn, slippageBps);
            const fees = feesProbedFor(
                args.target,
                await estimateAssetProgramFees({
                    ...probe,
                    asset: route.external,
                    depositAsset: assetInMax,
                    minNativeOut: nativeIn,
                    minUnderlyingOut: buyTarget,
                }),
            );
            return assetSizing(
                remoteFeeBuffer,
                fees,
                assetDepositNeeded(assetIn, fees),
                assetDepositNeeded(assetInMax, fees),
            );
        }

        const nativeIn = okValue(
            await quoteExactOut(chain, NATIVE, network.cash.location, buyTarget),
        );
        const nativeInMax = withHeadroom(nativeIn, slippageBps);
        const fees = feesProbedFor(
            args.target,
            await estimateFundingProgramFees({
                ...probe,
                nativeBalance: nativeInMax,
                minUnderlyingOut: buyTarget,
            }),
        );
        const keepNativeForFees = fees.payFeesNative + fees.dispatchNative;
        // An account the chain keeps open leaves the existential deposit behind, and the one
        // attempt the chain may refuse before the pipeline holds that back costs a dispatch fee.
        const keepAliveNative =
            (await chain.assetHub.constants.Balances.ExistentialDeposit()) + fees.dispatchNative;
        return {
            feesIn: "native",
            remoteFeeBuffer,
            keepNativeForFees,
            askedDeposit: nativeInMax + keepNativeForFees + keepAliveNative,
        };
    });
}

/**
 * The CASH a deposit already on the account converts to on a route, with the figures a conversion
 * of exactly that deposit is held to. On a tier paid in the deposit asset, the gate's figure is
 * the deposit itself.
 */
export type DepositValue = ConversionTerms & {
    /** CASH that reaches the account on People, a whole number of claim units. */
    receive: bigint;
};

type ValueArgs = SizingContext & {
    route: ConversionRoute;
    /** The deposit, in the route's deposit asset, not below zero. */
    deposit: bigint;
    /** What is kept back from a pool's quote, in basis points below 10,000. Pool tiers only. */
    slippageBps: bigint;
    /**
     * The unit a claim of CASH is made in, in CASH's base units. It also stands in for a deposit
     * smaller than itself where People's fee is read, so it must be an amount People will run a
     * transfer of.
     */
    claimUnit: bigint;
};

/**
 * What a deposit that has already landed converts to on `route`: each tier's sizing run
 * backwards, priced live. A short deposit, or one in another asset, is continued at this figure.
 * The tiers that swap through a pool keep `slippageBps` back from the quote, so the figure still
 * clears when the pool moves a little before the conversion; anything above it lands as extra
 * CASH. The figure is rounded down to a whole number of `claimUnit`. Null when the deposit does
 * not cover its own fees, or when less than one claim unit would arrive. Fails when a read fails,
 * and with `NoPoolPriceError` when a pool the route goes through gives no price, which says the
 * pool is missing and nothing about the deposit.
 */
export function quoteDepositValue(
    args: ValueArgs,
): Promise<Result<DepositValue | null, CashConversionError>> {
    return attempt(async () => {
        const { deposit, slippageBps, claimUnit } = args;
        if (deposit < 0n) {
            throw new CashConversionInputError(`a deposit of ${deposit} is below zero`);
        }
        if (claimUnit <= 0n) {
            throw new CashConversionInputError(`a claim unit of ${claimUnit} is not above zero`);
        }
        if (slippageBps < 0n || slippageBps >= 10_000n) {
            throw new CashConversionInputError(
                `a share of ${slippageBps} basis points kept back is not between 0 and 9999`,
            );
        }
        // People's fee does not depend on the amount, so the deposit, an amount of the route's
        // asset, stands in for the CASH sent, or one claim unit where the deposit is too little
        // for People to run a program on.
        const remoteFeeBuffer = await destinationFee(
            args,
            deposit > claimUnit ? deposit : claimUnit,
        );
        const reached = await cashReachedBy(args, remoteFeeBuffer);
        if (reached === null) return null;
        const units = (reached.cash - remoteFeeBuffer) / claimUnit;
        if (units < 1n) return null;
        const receive = units * claimUnit;
        return reached.keepNativeForFees === undefined
            ? { feesIn: "asset", receive, remoteFeeBuffer, quotedDeposit: deposit }
            : {
                  feesIn: "native",
                  receive,
                  remoteFeeBuffer,
                  keepNativeForFees: reached.keepNativeForFees,
              };
    });
}

/**
 * The CASH a deposit's conversion sends to People, before the buffer comes out of it, and the fee
 * native the pool tier fed with the native keeps. Null when the deposit leaves nothing to convert.
 */
async function cashReachedBy(
    args: ValueArgs,
    remoteFeeBuffer: bigint,
): Promise<{ cash: bigint; keepNativeForFees?: bigint } | null> {
    const { chain, network, route, deposit, slippageBps } = args;
    const probe = {
        chain,
        network,
        beneficiaryHex: NO_ONE,
        // The deposit stands in for the CASH sent here too, which is not known until the fees
        // are. The earmark can then encode a few bytes longer or shorter than the submitted
        // program's, and the dispatch fee measured differs from the call's by those bytes' price.
        remoteFeesCash: destinationEarmark(deposit, remoteFeeBuffer),
        transfer: args.transfer,
        feePayer: args.feePayer,
    };
    /** What the deposit leaves once `kept` is out of it, or null when that is nothing. */
    const leftAfter = (kept: bigint): bigint | null => (deposit > kept ? deposit - kept : null);
    /** A pool's price for an amount above zero. None means there is no pool to give one. */
    const priced = <Quote>(quote: Quote | null): Quote => {
        if (quote === null) throw new NoPoolPriceError("no pool prices what the deposit converts");
        return quote;
    };
    try {
        if (route.tier === "direct") {
            const fees = okValue(
                await estimateDirectProgramFees({ ...probe, depositUnderlying: deposit }),
            );
            const left = leftAfter(beyondSpend(fees));
            return left === null ? null : { cash: left };
        }
        if (route.tier === "psm") {
            const fees = okValue(
                await estimatePsmBatchFees({ ...probe, route, depositExternal: deposit }),
            );
            const left = leftAfter(beyondSpend(fees));
            return left === null ? null : { cash: psmMintOut(left, route.feeRate) };
        }
        if (isAssetPoolRoute(route)) {
            const asset = route.external;
            // Only a magnitude for the probe: the deposit itself stands in where the pool gives none.
            const nativeForDeposit = okValue(await quoteExactIn(chain, asset, NATIVE, deposit));
            const fees = okValue(
                await estimateAssetProgramFees({
                    ...probe,
                    asset,
                    depositAsset: deposit,
                    minNativeOut: nativeForDeposit ?? deposit,
                    minUnderlyingOut: deposit,
                }),
            );
            const left = leftAfter(beyondSpend(fees));
            if (left === null) return null;
            const quoted = priced(okValue(await quoteCashForAsset(chain, network, asset, left)));
            return { cash: lessSlippage(quoted.cashOut, slippageBps) };
        }
        const fees = okValue(
            await estimateFundingProgramFees({
                ...probe,
                nativeBalance: deposit,
                minUnderlyingOut: 1n,
            }),
        );
        const keepNativeForFees = fees.payFeesNative + fees.dispatchNative;
        const spend = leftAfter(keepNativeForFees);
        if (spend === null) return null;
        const cash = priced(
            okValue(await quoteExactIn(chain, NATIVE, network.cash.location, spend)),
        );
        return { cash: lessSlippage(cash, slippageBps), keepNativeForFees };
    } catch (cause) {
        // A deposit under what the program keeps out for its own fees has nothing to convert.
        if (cause instanceof DepositBelowFeesError) return null;
        throw cause;
    }
}
