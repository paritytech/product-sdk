// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The PSM tier's funding call: one Utility.batch_all that mints CASH from the account's external
 * through the PSM and sends it to the account's People address, by teleport or by reserve transfer
 * as the network allows, with its sizing, its fee estimate and its dry run.
 *
 * A batch of two calls rather than one XCM with a Transact: no XCM instruction swaps through the
 * PSM (ExchangeAsset resolves to the pool), and a batch says what it means where a Transact buries
 * a dispatch inside a program and depends on ExpectTransactStatus to fail with it. The mint
 * completes before the XCM runs, so the XCM withdraws what it needs from the account.
 *
 * Fees. The account holds only the external when the batch is dispatched, so the dispatch fee is
 * charged in it through ChargeAssetTxPayment, which prices it in the external's native pool. The
 * XCM's own fees are paid in the external too, priced in the same pool, from an allowance the mint
 * leaves on the account and the program withdraws, spends from and deposits the rest of back.
 * Every fee here is measured exactly, and the allowance carries the cushion over them once
 * (FEE_MARGIN_BPS, funding-program.ts); what the program does not spend of it comes back to the
 * account. The destination fee is the CASH earmark the pool tier uses.
 *
 * THE ACCOUNT'S EXTERNAL HOLDING MUST STAY ALIVE THROUGH THE BATCH. pallet-assets reaps an account a
 * transfer or withdrawal leaves below the asset's min_balance and sweeps the remainder with it, and
 * a deposit that would create an account below min_balance is refused. A mint that held back only
 * the allowance killed the account and the program failed at its first instruction with
 * FailedToTransactAsset, and a refund into a killed account failed with BelowMinimum. So the mint
 * holds back min_balance PLUS the allowance, the program withdraws only the allowance, and the
 * account never dips below min_balance: after the mint it holds both, after the withdrawal exactly
 * min_balance, after the refund min_balance plus the unspent allowance. That min_balance is read
 * live, never assumed, and staying on the account is its accepted cost.
 *
 * Atomicity. batch_all reverts the mint when the XCM returns an error, but an XCM that completes
 * while trapping assets or landing short returns Ok. The dry run of the whole batch before the
 * submit refuses those, so the two together give all-or-nothing.
 */
import type { Result } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import type { CashTransfer } from "./cash-transfer.js";
import { CashConversionError, DepositBelowFeesError, attempt } from "./errors.js";
import {
    type AssetHubProgramApi,
    type AssetLegFees,
    type DryRunLanding,
    type ExecuteArgs,
    type PeopleProgramApi,
    type ProgramTx,
    type Weight,
    buildPsmFundingProgram,
    dryRunFundingProgram,
    forwardedProgramStandIn,
    minBalanceOf,
    priceDelivery,
    priceDispatchFee,
    realForwardedProgram,
    weighAndPrice,
    withFeeMargin,
} from "./funding-program.js";
import type { PsmRoute } from "./route.js";
import type { ConversionNetwork } from "./stack.js";

/** Parts in a Permill. */
export const PERMILL = 1_000_000n;

/** `Permill::mul_ceil(amount)` as the pallet computes the fee: the product rounded up. */
export function permillMulCeil(amount: bigint, rate: number): bigint {
    const parts = BigInt(rate);
    return (amount * parts + PERMILL - 1n) / PERMILL;
}

/**
 * The CASH a mint pays out for `cashIn` CASH worth of the external: the amount minus the fee the
 * pallet takes on it.
 */
export function psmMintOut(cashIn: bigint, feeRate: number): bigint {
    return cashIn - permillMulCeil(cashIn, feeRate);
}

/** `amount` in `from` decimals, in `to` decimals. Rounds up, so a figure that must be reached is. */
function scaleUnits(amount: bigint, from: number, to: number): bigint {
    const shift = to - from;
    if (shift >= 0) return amount * 10n ** BigInt(shift);
    const divisor = 10n ** BigInt(-shift);
    return (amount + divisor - 1n) / divisor;
}

/**
 * The gross a PSM swap at `feeRate` must take in for at least `net` to come out: the smallest `A`
 * with `A - ceil(feeRate × A) >= net`, which is `ceil(net / (1 - feeRate))` exactly, since
 * `ceil(x) <= n` for an integer `n` is `x <= n`. The mint's and the redeem's inverse alike, as both
 * charge the fee on the gross. No headroom: the PSM's rate is fixed, so this does not drift
 * between quote and execution. Throws for a rate that keeps nothing, which no route carries:
 * `chooseRoute` passes over a PSM charging one and `recordedRoute` refuses one.
 */
export function psmGrossFor(net: bigint, feeRate: number): bigint {
    const keep = PERMILL - BigInt(feeRate);
    if (keep <= 0n)
        throw new CashConversionError(`psm sizing: a fee of ${feeRate} parts keeps nothing`);
    return (net * PERMILL + keep - 1n) / keep;
}

/** The decimals of the PSM pair, as its instance and approval records carry them. */
export type PsmDecimals = { internal: number; external: number };

/**
 * The mint that pays out at least `cashOut`, by `psmGrossFor`. `cashMinted` is what that mint pays
 * out, at least `cashOut`.
 */
export function sizePsmMint(
    cashOut: bigint,
    route: PsmRoute,
    decimals: PsmDecimals,
): { externalIn: bigint; cashMinted: bigint } {
    const cashIn = psmGrossFor(cashOut, route.feeRate);
    const externalIn = scaleUnits(cashIn, decimals.internal, decimals.external);
    return {
        externalIn,
        cashMinted: psmMintOut(
            scaleUnits(externalIn, decimals.external, decimals.internal),
            route.feeRate,
        ),
    };
}

export interface PsmBatchArgs {
    route: PsmRoute;
    network: ConversionNetwork;
    /** The external the mint consumes, in its base units. */
    externalIn: bigint;
    /** The CASH the mint pays out, withdrawn whole into the holding. */
    cashMinted: bigint;
    /**
     * The allowance for local execution plus delivery, in the external: the estimate with
     * FEE_MARGIN_BPS on top. The mint leaves it on the account beside the external's min_balance,
     * the program withdraws it, and what it does not spend comes back to the account.
     */
    feeAllowanceExternal: bigint;
    /** Destination fee allowance in CASH. */
    remoteFeesCash: bigint;
    beneficiaryHex: string;
    /** How the CASH moves to People. */
    transfer: CashTransfer;
    /** The declared weight ceiling of the execute. Defaults to FUNDING_PROGRAM_MAX_WEIGHT. */
    maxWeight?: Weight;
}

/** The batch and the execute's arguments, kept for describing a rejection. */
export interface PsmBatch {
    batch: ProgramTx;
    execArgs: ExecuteArgs;
}

/**
 * `Utility.batch_all([Psm.mint, PolkadotXcm.execute])`, in that order, and the execute's
 * arguments for describing a rejection.
 */
export function buildPsmBatch(api: AssetHubProgramApi, args: PsmBatchArgs): PsmBatch {
    const execArgs = buildPsmFundingProgram({
        withdrawCash: args.cashMinted,
        localFees: { id: args.route.external, amount: args.feeAllowanceExternal },
        remoteFeesCash: args.remoteFeesCash,
        beneficiaryHex: args.beneficiaryHex,
        network: args.network,
        transfer: args.transfer,
        maxWeight: args.maxWeight,
    });
    const mint = api.tx.Psm.mint({
        internal_asset: args.network.cash.location,
        external_asset: args.route.external,
        external_amount: args.externalIn,
        max_fee: args.route.feeRate,
    });
    const execute = api.tx.PolkadotXcm.execute(execArgs);
    const batch = api.tx.Utility.batch_all({ calls: [mint.decodedCall, execute.decodedCall] });
    return { batch, execArgs };
}

/**
 * Every cost of the batch, measured against the batch itself, all in the external. Fails when the
 * runtime declines a read, and with `DepositBelowFeesError` when the deposit does not cover what is
 * held back from the mint.
 */
export function estimatePsmBatchFees(args: {
    api: AssetHubProgramApi;
    network: ConversionNetwork;
    route: PsmRoute;
    beneficiaryHex: string;
    /**
     * The external the batch is carved from, at its real magnitude: the dispatch fee has a per-byte
     * component and compact-encoded amounts change length with magnitude.
     */
    depositExternal: bigint;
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
     * The account, once it holds the external. The delivery fee is then priced from the real
     * forwarded program instead of the stand-in.
     */
    dryRunFrom?: string;
}): Promise<Result<AssetLegFees, CashConversionError>> {
    const what = "psm batch fee estimate";
    return attempt(async () => {
        const external = args.route.external;
        const minBalance = await minBalanceOf(args.api, external, what);
        // The batch carved from the deposit with `feeAllowance` and `dispatchExternal` kept out of
        // the mint beside the min_balance. Only the amounts' encoded lengths matter to the fees
        // read off it.
        const probe = (feeAllowance: bigint, dispatchExternal: bigint, maxWeight?: Weight) => {
            const externalIn = args.depositExternal - dispatchExternal - minBalance - feeAllowance;
            if (externalIn <= 0n) {
                throw new DepositBelowFeesError(
                    `${what}: ${args.depositExternal} of the external does not cover the ${minBalance + feeAllowance} held back for fees`,
                );
            }
            return buildPsmBatch(args.api, {
                route: args.route,
                network: args.network,
                externalIn,
                cashMinted: psmMintOut(externalIn, args.route.feeRate),
                feeAllowanceExternal: feeAllowance,
                remoteFeesCash: args.remoteFeesCash,
                beneficiaryHex: args.beneficiaryHex,
                transfer: args.transfer,
                maxWeight,
            });
        };

        // Only the instruction list matters for the weight, and the dry run below needs an
        // allowance that clears, so a quarter of the deposit.
        const rough = probe(args.depositExternal / 4n, 0n);
        const { maxWeight, localFee: localExternal } = await weighAndPrice(
            args.api,
            rough.execArgs.message,
            external,
            what,
        );

        // The forwarded program sets the delivery fee through its size. The real one comes from a
        // dry run of the batch, since the account holds the external and not the CASH the execute
        // withdraws.
        const forwarded =
            (args.dryRunFrom === undefined
                ? null
                : await realForwardedProgram(
                      args.api,
                      rough.batch.decodedCall,
                      args.network,
                      args.dryRunFrom,
                  )) ??
            forwardedProgramStandIn(
                args.network,
                psmMintOut(args.depositExternal, args.route.feeRate),
                args.beneficiaryHex,
                args.transfer,
            );
        const deliveryExternal = await priceDelivery(
            args.api,
            args.network,
            forwarded,
            external,
            what,
        );

        // Price the dispatch against the batch carrying the final amounts and the declared weight,
        // so the charge it predicts is the charge the submitted batch pays. The dispatch fee itself
        // is not yet known to keep out of the probe's mint; a few thousand units do not change a
        // compact encoding's length. The submit prices the batch it sends once more.
        const dispatch = await priceDispatchFee(
            args.api,
            probe(localExternal + deliveryExternal, 0n, maxWeight).batch,
            args.feePayer,
            external,
        );
        if (!dispatch.ok) {
            throw new CashConversionError(`${what}: ${dispatch.error.message}`, {
                cause: dispatch.error,
            });
        }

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
 * The atomicity gate for the batch: `dryRunFundingProgram` over the whole batch rather than the
 * bare execute, so the mint runs in the dry run too. Refuses, with the reason, a batch Asset Hub
 * rejects (the PSM refusing the mint included), one that would trap assets on either chain, and
 * one that would land less than `mustLand` on People.
 */
export function dryRunPsmBatch(args: {
    api: AssetHubProgramApi;
    peopleApi: PeopleProgramApi;
    network: ConversionNetwork;
    batch: PsmBatch;
    /** The account: it signs the batch and holds the external. */
    from: string;
    beneficiaryHex: string;
    /** The least CASH that must reach the beneficiary. */
    mustLand: bigint;
}): Promise<Result<DryRunLanding, CashConversionError>> {
    return dryRunFundingProgram({
        api: args.api,
        peopleApi: args.peopleApi,
        network: args.network,
        execArgs: args.batch.execArgs,
        call: args.batch.batch.decodedCall,
        from: args.from,
        beneficiaryHex: args.beneficiaryHex,
        mustLand: args.mustLand,
    });
}
