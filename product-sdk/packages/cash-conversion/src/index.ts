// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * @parity/product-sdk-cash-conversion — an asset on Asset Hub becoming CASH on People, and back.
 *
 * The package hard-codes no network and no asset. Every function that reads a chain takes the
 * chain client the caller got from the host, and its type names the part it reads. The network
 * is the stack of the Asset Hub that client is connected to, and Asset Hub says whether a given
 * asset can be received and converted.
 *
 * ```ts
 * import { getChainAPI } from "@parity/product-sdk-chain-client";
 * import {
 *     assetHubLocal,
 *     canConvert,
 *     conversionNetwork,
 *     readAssetFacts,
 * } from "@parity/product-sdk-cash-conversion";
 *
 * const chain = await getChainAPI();
 * const network = await conversionNetwork(chain);
 * if (!network.ok) throw network.error;
 * // `assetId` is the pallet-assets id, on this network's Asset Hub, of the asset to ask about.
 * const asset = await readAssetFacts(chain, assetHubLocal(assetId));
 * if (asset.ok && canConvert(asset.value)) {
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
    FundingTimeoutError,
    FundingTrappedError,
    NoCashTransferError,
    NoPoolPriceError,
    ProgramRejectedError,
    StackDescriptorError,
    TargetBelowFeesError,
} from "./errors.js";

export {
    ASSETS_PALLET_INSTANCE,
    NATIVE,
    assetHubLocal,
    assetHubLocalFromSibling,
    canConvert,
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

export type {
    ExistentialDepositRead,
    NativeAccount,
    SendableNativeOptions,
} from "./native-balance.js";

export { conversionNetwork } from "./stack.js";
export type {
    ChainSpecSource,
    ConversionChain,
    ConversionNetwork,
    PeopleNetworkReads,
    StackAsset,
    StackChain,
    StackDescriptor,
} from "./stack.js";

export {
    chooseRoute,
    encodeRoute,
    isAssetPoolRoute,
    mintingOpen,
    readRedeemCapacity,
    recordedRoute,
    routeAsset,
} from "./route.js";
export type {
    AssetPoolRoute,
    ConversionRoute,
    DirectRoute,
    PoolRoute,
    PsmReads,
    PsmRoute,
    RouteQuery,
    SavedRoute,
} from "./route.js";

export {
    FEE_MARGIN_BPS,
    FUNDING_PROGRAM_MAX_WEIGHT,
    buildAssetFundingProgram,
    buildDirectFundingProgram,
    buildFundingProgram,
    buildPsmFundingProgram,
    destinationEarmark,
    dryRunFundingProgram,
    estimateAssetProgramFees,
    estimateDestinationFeeCash,
    estimateDirectProgramFees,
    estimateFundingProgramFees,
    priceDispatchFee,
} from "./funding-program.js";
export type {
    AssetHubProgramApi,
    AssetLegFees,
    Call,
    CallDryRun,
    DryRunLanding,
    ExecuteArgs,
    FundingProgramFees,
    Instruction,
    PeopleProgramApi,
    ProgramTx,
    PsmMintArgs,
    Versioned,
    VersionedXcm,
    Weight,
    XcmDryRun,
} from "./funding-program.js";

export {
    buildPsmBatch,
    dryRunPsmBatch,
    estimatePsmBatchFees,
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

export { quoteFunding } from "./quote.js";
export type { FundingQuote, FundingQuoteInput } from "./quote.js";

export { freshFundingRunState, runFunding } from "./run.js";
export type {
    FundingRunInput,
    FundingRunOutcome,
    FundingRunState,
    FundingRunStatus,
} from "./run.js";

export {
    encodeQuote,
    encodeRunState,
    encodeSizing,
    encodeTickState,
    recordedQuote,
    recordedRunState,
    recordedSizing,
    recordedTickState,
} from "./saved.js";
export type { SavedQuote, SavedRunState, SavedSizing, SavedTickState } from "./saved.js";

export { findTrap } from "./trap.js";
export type { PeopleCodecs, PeopleTrapReads, Trap } from "./trap.js";

export { peopleAssetBalance, peopleNativeBalance } from "./people.js";
export type { PeopleBalanceReads } from "./people.js";

export { chooseCashTransfer } from "./cash-transfer.js";
export type { CashTransfer, UnsafeApiSource } from "./cash-transfer.js";
