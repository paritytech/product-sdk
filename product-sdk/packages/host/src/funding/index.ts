// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `@parity/product-sdk-host/funding-provider` — the worker side of the
 * funding modality, for funding providers.
 *
 * A funding provider moves value into or out of the user's balance. Its
 * worker runs each session the core assigns it end to end: it takes the
 * user's payment on its own rail and credits the user with `payment.topUp`,
 * or collects with `payment.request` and pays the user out. The core decides
 * the outcome from the top-ups and payments the worker names.
 *
 * This module carries what every provider needs to do that safely:
 * {@link serveFunding} answers the core's calls to the worker (quotes,
 * assignments, cancels and cancel decisions) and runs the sessions, and a
 * {@link FundingSession} saves to the worker's host storage before every
 * external step and moves funds under ids that make a repeat safe, so a
 * worker that crashes or restarts carries on without moving funds twice. How
 * a provider takes payments, prices and converts stays its own.
 *
 * Network and token icons ship in the provider's worker archive, under
 * {@link FUNDING_ICONS_DIR}: see {@link fundingNetworkIconPath} and
 * {@link fundingTokenIconPath}.
 *
 * A subpath of its own, so products that are not funding providers do not
 * carry it.
 *
 * @module
 */
export { PROVIDER_STUCK, serveFunding } from "./serve.js";
export type {
    CancelAnswer,
    FundingProviderHandlers,
    FundingServer,
    QuoteContext,
    ServeFundingOptions,
} from "./serve.js";
export { DEFAULT_FUNDING_TIMING } from "./session.js";
export type {
    CancelOffer,
    FailureCode,
    FundingSession,
    FundingTiming,
    PageResult,
    PaymentOutcome,
    ReportOutcome,
    SessionCancel,
    TopUpOutcome,
} from "./session.js";
export { sessionStateKey } from "./state.js";
export type { Journal, JournalEntry, SavedCancel, SavedStateSpec } from "./state.js";
export { deriveId } from "./ids.js";
export { updateName } from "./order.js";
export {
    QUOTE_ID_MAX_LENGTH,
    quoteId,
    quoteProblem,
    quoted,
    refuse,
    validateAsk,
} from "./quotes.js";
export type { AskPolicy, QuoteTerms } from "./quotes.js";
export {
    FUNDING_ICONS_DIR,
    FUNDING_ICON_SIZE,
    fundingNetworkIconPath,
    fundingTokenIconPath,
} from "./icons.js";
export { accountContext, deriveEntropyAccount } from "./accounts.js";
export type { EntropyAccount } from "./accounts.js";
export { screenChannel, screenSession, submitScreenAction } from "./screen.js";
export type { ScreenAction, ScreenChannel } from "./screen.js";
export {
    FundingAbortedError,
    FundingFailed,
    FundingProviderError,
    PaymentRefusedError,
    ReportRefusedError,
    SessionOverError,
    StorageFullError,
    TopUpRefusedError,
    hostErrorTag,
    isTransient,
} from "./errors.js";
export { poll, retry, sleep, waitUntil } from "./time.js";
export type { RetryOptions } from "./time.js";
export type { FundingClient } from "./client.js";
export type {
    FundingAssignment,
    FundingCancelAnswer,
    FundingCancelDecision,
    FundingDeposit,
    FundingDetail,
    FundingDirection,
    FundingFact,
    FundingFailure,
    FundingFrameOutcome,
    FundingFrameTarget,
    FundingInboundUpdate,
    FundingOutboundUpdate,
    FundingPayout,
    FundingQuote,
    FundingQuoteAnswer,
    FundingQuoteAsk,
    FundingQuoteRefusal,
    FundingRail,
    FundingReceived,
    FundingUpdate,
    PaymentTopUpSource,
} from "@parity/truapi";
