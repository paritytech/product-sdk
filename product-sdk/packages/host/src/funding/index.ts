// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `@parity/product-sdk-host/funding-provider` — the worker side of the
 * funding modality, for funding providers.
 *
 * A funding provider moves value into or out of the user's balance. Its
 * worker runs each session the core assigns it end to end: it takes the
 * user's payment on its own rail and credits the user with a top-up, or
 * collects with a payment request and pays the user out. The core decides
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
export { serveFunding } from "./serve.js";
export type {
    CancelAnswer,
    FundingProviderHandlers,
    FundingServer,
    QuoteContext,
    ServeFundingOptions,
} from "./serve.js";
export type {
    CancelOffer,
    CreditPart,
    FailureCode,
    FundingSession,
    FundingTiming,
    PageResult,
    PaymentOutcome,
    ReportOutcome,
    SessionCancel,
    TopUpOutcome,
} from "./session.js";
export type { SavedStateSpec } from "./state.js";
export { quoteId, quoteProblem, quoted, refuse, validateAsk } from "./quotes.js";
export type { AskPolicy, QuoteTerms } from "./quotes.js";
export {
    FUNDING_ICONS_DIR,
    FUNDING_ICON_SIZE,
    fundingNetworkIconPath,
    fundingTokenIconPath,
} from "./icons.js";
export { deriveEntropyAccount } from "./accounts.js";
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
    isTransient,
} from "./errors.js";
// For a provider's own calls: retry what `isTransient` says may clear, on the session's signal.
export { retry, sleep } from "./time.js";
export type { RetryOptions } from "./time.js";
export type { FundingClient } from "./client.js";
// The wire types a handler or a session call takes or returns.
export type {
    FundingDeposit,
    FundingDirection,
    FundingFact,
    FundingFailure,
    FundingFrameOutcome,
    FundingPayout,
    FundingQuote,
    FundingQuoteAnswer,
    FundingQuoteAsk,
    FundingQuoteRefusal,
    FundingRail,
    PaymentTopUpSource,
} from "@parity/truapi";
