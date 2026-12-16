// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * @parity/product-sdk-cash-conversion — an asset on Asset Hub becoming CASH on People, and back.
 *
 * The package hard-codes no network and no asset. It reads the network from a Trinity stack
 * descriptor, takes the chains as typed APIs the caller connected through the host, and asks
 * Asset Hub whether a given asset can be received and converted.
 *
 * ```ts
 * import {
 *     assetHubLocal,
 *     canFund,
 *     conversionNetwork,
 *     readAssetFacts,
 * } from "@parity/product-sdk-cash-conversion";
 *
 * const network = conversionNetwork(descriptor);
 * if (!network.ok) throw network.error;
 * // `assetId` is the pallet-assets id, on this network's Asset Hub, of the asset to ask about.
 * const asset = await readAssetFacts(client.assetHub, assetHubLocal(assetId));
 * if (asset.ok && canFund(asset.value)) {
 *     console.log(`${asset.value.symbol} can be converted into CASH`);
 * }
 * ```
 *
 * @packageDocumentation
 */

export {
    CashConversionError,
    CashConversionInputError,
    DepositBelowFeesError,
    FundingHeldError,
    FundingPriceError,
    FundingShortfallError,
    FundingTrappedError,
    NoCashTransferError,
    ProgramRejectedError,
    StackDescriptorError,
} from "./errors.js";

export {
    ASSETS_PALLET_INSTANCE,
    NATIVE,
    assetHubLocal,
    assetHubLocalFromSibling,
    canFund,
    isNative,
    localAssetId,
    priceNativeFeeIn,
    quoteExactIn,
    quoteExactOut,
    readAssetFacts,
    readDeposit,
    readMinBalance,
    sameLocation,
} from "./asset.js";
export type {
    AssetFacts,
    AssetHubAssetReads,
    AssetHubDepositReads,
    AssetHubFeeQuotes,
    AssetHubPoolQuotes,
    FeeQuoteOptions,
    Junction,
    Junctions,
    Location,
    NetworkId,
    ReadOptions,
} from "./asset.js";

export { sendableNative } from "./native-balance.js";
export type {
    ExistentialDepositRead,
    NativeAccount,
    SendableNativeOptions,
} from "./native-balance.js";

export { conversionNetwork } from "./stack.js";
export type {
    ConversionChain,
    ConversionNetwork,
    StackAsset,
    StackChain,
    StackDescriptor,
} from "./stack.js";

export {
    MINT_MARGIN_FLOOR_CASH,
    REDEEM_MARGIN_FLOOR_CASH,
    ROUTE_MARGIN_BPS,
    chooseRoute,
    depositAssetOf,
    isAssetPoolRoute,
    mintHeadroom,
    mintingOpen,
    readRedeemCapacity,
    recordedRoute,
    wholeCash,
    withMargin,
} from "./route.js";
export type {
    AssetPoolRoute,
    ConversionRoute,
    DotUsdRoute,
    PoolRoute,
    PsmReads,
    PsmRoute,
    RouteQuery,
} from "./route.js";

export { pickRoute } from "./route-pick.js";
export type { RouteAnswer, RouteDecline, RoutePick } from "./route-pick.js";

export {
    FEE_MARGIN_BPS,
    FUNDING_PROGRAM_MAX_WEIGHT,
    buildAssetFundingProgram,
    buildDotUsdFundingProgram,
    buildFundingProgram,
    buildPsmFundingProgram,
    claimer,
    destinationEarmark,
    dryRunFundingProgram,
    estimateAssetProgramFees,
    estimateDestinationFeeCash,
    estimateDotUsdProgramFees,
    estimateFundingProgramFees,
    extractFungibleAmount,
    forwardedProgramStandIn,
    peopleDest,
    priceDispatchFee,
    realForwardedProgram,
    receivedIn,
    sortedAssets,
    withFeeMargin,
} from "./funding-program.js";
export type {
    AssetHubProgramApi,
    AssetLegFees,
    Call,
    CallDryRun,
    DryRunLanding,
    ExecuteArgs,
    FundingProgramFees,
    Inclusion,
    Instruction,
    PeopleProgramApi,
    ProgramTx,
    PsmMintArgs,
    TxOptions,
    TxWatch,
    TxWatchEvent,
    Versioned,
    VersionedXcm,
    Weight,
    XcmDryRun,
} from "./funding-program.js";

export {
    PERMILL,
    buildPsmBatch,
    dryRunPsmBatch,
    estimatePsmBatchFees,
    permillMulCeil,
    psmGrossFor,
    psmMintOut,
    sizePsmMint,
} from "./psm-batch.js";
export type { PsmBatch, PsmBatchArgs } from "./psm-batch.js";

export { freshTickState, tickOnce } from "./pipeline.js";
export type {
    AssetHubChainReads,
    ConversionFact,
    FundingBalances,
    FundingStep,
    TickApi,
    TickInput,
    TickOutcome,
    TickPeopleApi,
    TickState,
} from "./pipeline.js";

export { quoteDepositValue, sizeFunding } from "./sizing.js";
export type {
    AssetSizing,
    AssetTerms,
    ConversionTerms,
    DepositValue,
    FundingSizing,
    NativeSizing,
    NativeTerms,
    SizingApi,
    SizingContext,
} from "./sizing.js";

export { TRAP_SCAN_MAX, findTrap, trapKey, trapScanSpan, trappedCash } from "./trap.js";
export type { PeopleCodecs, PeopleTrapReads, Trap } from "./trap.js";

export { peopleAssetBalance, peopleNativeBalance } from "./people.js";
export type { PeopleBalanceReads } from "./people.js";

export { chooseCashTransfer } from "./cash-transfer.js";
export type { CashTransfer, UnsafeApiSource } from "./cash-transfer.js";

export {
    creditedTo,
    forwardedTo,
    siblingOrigin,
    signedOrigin,
    trappedIn,
    xcmErrorName,
} from "./xcm-dry-run.js";

export { describeDispatchError, psmRefusalKind } from "./dispatch-error.js";
export type { PsmRefusalKind } from "./dispatch-error.js";
