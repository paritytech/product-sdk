// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * One funding session as a provider's worker runs it: its saved state, its
 * reports, the funds it moves and the screens it shows.
 *
 * Funds only move through journaled steps. `topUp`, `request` and `action`
 * write their step to the journal and save it in the worker's host storage
 * before they call out, so a worker that restarts finds every top-up, payment
 * request and external order again under the same id instead of starting a
 * second one.
 *
 * @module
 */
import type {
    FundingAssignment,
    FundingCancelAnswer,
    FundingDeposit,
    FundingDirection,
    FundingFact,
    FundingFailure,
    FundingFrameOutcome,
    FundingFrameTarget,
    FundingInboundUpdate,
    FundingOutboundUpdate,
    FundingPayout,
    FundingQuote,
    FundingUpdate,
    HexString,
    HostPaymentStatusSubscribeItem,
    HostPaymentTopUpStatusSubscribeItem,
    PaymentTopUpSource,
} from "@parity/truapi";
import type { Logger } from "@parity/product-sdk-logger";

import { HostTimeoutError } from "../errors.js";
import { type FundingClient, call } from "./client.js";
import { type EntropyAccount, deriveEntropyAccount } from "./accounts.js";
import {
    FundingAbortedError,
    FundingFailed,
    PaymentRefusedError,
    ReportRefusedError,
    SessionOverError,
    StorageFullError,
    TopUpRefusedError,
    hostErrorTag,
} from "./errors.js";
import { deriveId } from "./ids.js";
import { coreHas, isAfterRelease, namedFunds, updateName, updateRank } from "./order.js";
import {
    type Journal,
    type JournalEntry,
    type SavedCancel,
    type SavedStateSpec,
    decodeEnvelope,
    encodeEnvelope,
    sessionStateKey,
} from "./state.js";
import { retry, sleep, waitUntil } from "./time.js";

/** How long a session waits and how often it retries. */
export interface FundingTiming {
    /** First wait before a session that stopped on an error runs again, doubling. Default 5 s. */
    restartBaseMs: number;
    /** Longest wait before a session that stopped on an error runs again. Default 10 min. */
    restartMaxMs: number;
    /** First wait between tries of a report, save or call. Default 1 s. */
    retryBaseMs: number;
    /** Longest wait between tries. Default 30 s. */
    retryMaxMs: number;
    /** Tries of a report, save or call before the session restarts. Default 8. */
    retryAttempts: number;
    /**
     * Tries of a payout report the core still refuses once the withdrawal's
     * payment completed, after which the core is taken to have it already,
     * as after a restart. Before the payment completes such a report waits
     * for it, however long it takes. Default 10.
     */
    afterReleaseAttempts: number;
    /** Time `onQuote` has to answer; the core gives up at 10 s. Default 9 s. */
    quoteDeadlineMs: number;
    /**
     * How long a cancel or cancel decision waits for its session to be
     * running here before it goes unanswered, so the core asks again. The
     * core waits a minute for an answer. Default 30 s.
     */
    cancelWaitMs: number;
}

/** The timing a session uses when none is given. */
export const DEFAULT_FUNDING_TIMING: FundingTiming = {
    restartBaseMs: 5_000,
    restartMaxMs: 10 * 60_000,
    retryBaseMs: 1_000,
    retryMaxMs: 30_000,
    retryAttempts: 8,
    afterReleaseAttempts: 10,
    quoteDeadlineMs: 9_000,
    cancelWaitMs: 30_000,
};

/**
 * What a report came to:
 * - `"stored"`: the host took it;
 * - `"already"`: the core already has it, from before a restart;
 * - `"funds-moving"`: a `Failed` the core refused because funds are moving,
 *   so the top-ups or payment decide the outcome instead.
 */
export type ReportOutcome = "stored" | "already" | "funds-moving";

/** How a top-up ended. */
export type TopUpOutcome =
    | { tag: "Claimed" }
    | { tag: "ClaimedPartially"; actualClaimed: bigint }
    | { tag: "NotClaimed" };

/** How a payment ended. */
export type PaymentOutcome =
    | { tag: "Completed" }
    | { tag: "ClaimedPartially"; actualClaimed: bigint }
    | { tag: "Failed"; reason: string };

/** How an external page closed. */
export type PageResult =
    | { tag: "Returned"; url: URL; params: URLSearchParams }
    | { tag: "Dismissed" }
    | { tag: "Closed" };

/** The terms a provider offers to cancel on, in balance units. */
export interface CancelOffer {
    /** What cancelling costs the user. */
    fee: bigint;
    /** What the user gets back: for a withdrawal, the top-up {@link FundingSession.refund} makes. */
    refund: bigint;
    /** Unix ms the offer lapses at; the core then declines it for the user. */
    expiresAt?: number;
}

/** A failure reason, or the tag of one that carries no data. */
export type FailureCode = Exclude<FundingFailure, { tag: "Other" }>["tag"];

/** The parts a session credits in: the core takes three top-ups for one session. */
const CREDIT_PARTS = [0, 1, 2] as const;

/** Which of a session's credits a top-up is. */
export type CreditPart = (typeof CREDIT_PARTS)[number];

/** The journal steps the session names itself; a credit's is `topup/<part>`. */
const CREDIT_STEP = "topup";
const PAYMENT_STEP = "payment";
const REFUND_STEP = "refund";
/** The journal step {@link FundingSession.markPaymentSeen} writes. */
const PAYMENT_SEEN_STEP = "payment-seen";

/** Whether `step` is one the session names itself, which an action cannot take. */
const isSessionStep = (step: string) =>
    step === PAYMENT_STEP ||
    step === REFUND_STEP ||
    step === PAYMENT_SEEN_STEP ||
    step.startsWith(`${CREDIT_STEP}/`);

/** Check `url` is https with a host and no credentials, as the host requires. */
function checkHttps(url: string, what: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new TypeError(`${what} is not a URL: ${url}`);
    }
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
        throw new TypeError(`${what} must be https with a host and no credentials: ${url}`);
    }
    return parsed;
}

/**
 * Follow a host status stream until `final` picks a value. A stream that
 * ends or fails, or an id the host does not know yet, is followed again after
 * a doubling wait.
 */
async function follow<Item, R>(
    open: () => {
        subscribe(observer: {
            next?: (item: Item) => void;
            error?: (reason: unknown) => void;
            complete?: () => void;
        }): { unsubscribe(): void };
    },
    final: (item: Item) => R | undefined,
    signal: AbortSignal,
    timing: FundingTiming,
): Promise<R> {
    let delay = timing.retryBaseMs;
    for (;;) {
        const outcome = await new Promise<{ value: R } | undefined>((resolve, reject) => {
            if (signal.aborted) return reject(new FundingAbortedError("following a status"));
            let settled = false;
            const finish = (value: { value: R } | undefined) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener("abort", onAbort);
                queueMicrotask(() => subscription.unsubscribe());
                resolve(value);
            };
            const onAbort = () => {
                if (settled) return;
                settled = true;
                subscription.unsubscribe();
                reject(new FundingAbortedError("following a status"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            const subscription = open().subscribe({
                next: (item) => {
                    const value = final(item);
                    if (value !== undefined) finish({ value });
                },
                error: () => finish(undefined),
                complete: () => finish(undefined),
            });
        });
        if (outcome) return outcome.value;
        await sleep(delay, signal);
        delay = Math.min(delay * 2, timing.retryMaxMs);
    }
}

/** What a session needs from the server that runs it. */
export interface SessionContext<S> {
    client: FundingClient;
    assignment: FundingAssignment;
    /** What the session kept in storage, as read when it started. */
    saved: HexString | undefined;
    spec: SavedStateSpec<S>;
    timing: FundingTiming;
    logger: Logger;
    /** Aborts the session: a cancel the provider honoured, or the server stopping. */
    signal: AbortSignal;
}

/** What a session keeps in storage. */
interface Stored<S> {
    state: S;
    journal: Journal;
    cancel: SavedCancel | undefined;
}

/** What a session's open or accepted cancel offer is. */
export type SessionCancel = CancelOffer & { state: "offered" | "accepted" };

/**
 * What `serveFunding` does to a session it runs. Kept off the class, so the
 * session a handler gets cannot do it.
 */
export interface SessionControls {
    /** Run the session on `signal` from now on, as when it settles an accepted cancel. */
    rebind(signal: AbortSignal): void;
    /** The core's last ranked step: what it held when the session was handed over, then every step reported since. */
    lastStep(): FundingUpdate | undefined;
    /** Run the session's end hooks. */
    runEndHooks(): Promise<void>;
    /** Drop the session's stored state, once the core no longer serves it. */
    forgetState(): Promise<void>;
    /** Report the session's `Failed` ending, on a signal of its own. */
    reportFailure(reason: FundingFailure): Promise<ReportOutcome>;
    /** Save `offer` as open and return the answer the core takes for it. */
    recordOffer(offer: CancelOffer): Promise<FundingCancelAnswer>;
    /** Save that the user accepted the offer on `terms`. */
    markCancelAccepted(terms: { fee: bigint; refund: bigint }): Promise<void>;
    /** Clear a declined or lapsed offer. Returns whether one was open. */
    markCancelDeclined(): Promise<boolean>;
}

const controls = new WeakMap<object, SessionControls>();

/** The controls of a session; for `serveFunding` only, and not exported from the package. */
export function sessionControls<S>(session: FundingSession<S>): SessionControls {
    const found = controls.get(session);
    if (!found) throw new TypeError("not a funding session");
    return found;
}

/**
 * A funding session the provider's worker runs, handed to `onAssigned`.
 *
 * Read the provider's state from {@link state}, change it with
 * {@link checkpoint}, report with the update helpers, and move funds only
 * through {@link credit}, {@link collect} and {@link refund}, and
 * {@link action} for anything external.
 */
export class FundingSession<S> {
    readonly intent: string;
    readonly direction: FundingDirection;
    /** The amount asked for, in balance units; undefined when the user picks it on the provider's screens. */
    readonly amount: bigint | undefined;
    /** The quote the user chose, if any. */
    readonly quote: FundingQuote | undefined;
    /** Unix ms the session expires at unless the provider reports, while no funds move. */
    readonly expiresAt: bigint | undefined;
    /** Whether storage held state this provider saved for the session (a restart). */
    readonly resumed: boolean;

    readonly #client: FundingClient;
    readonly #spec: SavedStateSpec<S>;
    readonly #timing: FundingTiming;
    readonly #log: Logger;
    #signal: AbortSignal;
    #state: S;
    #journal: Journal;
    #cancel: SavedCancel | undefined;
    /** The last save queued; the next one starts once it ends. */
    #saving: Promise<void> = Promise.resolve();
    #lastStep: FundingUpdate | undefined;
    #received = false;
    /** The withdrawal's payment completed, so the core has released it. */
    #released = false;
    readonly #onEnd = new Set<() => Promise<void> | void>();
    readonly #accounts = new Map<string, Promise<EntropyAccount>>();

    constructor(context: SessionContext<S>) {
        const { assignment } = context;
        this.intent = assignment.intent;
        this.direction = assignment.direction;
        this.amount = assignment.amount;
        this.quote = assignment.quote;
        this.expiresAt = assignment.expiresAt;
        this.#signal = context.signal;
        this.#client = context.client;
        this.#spec = context.spec;
        this.#timing = context.timing;
        this.#log = context.logger;
        const restored = decodeEnvelope(context.saved, assignment, context.spec);
        this.#state = restored.state;
        this.#journal = restored.journal;
        this.#cancel = restored.cancel;
        this.resumed = restored.resumed;
        this.#lastStep = assignment.lastUpdate;
        const rank = assignment.lastUpdate ? updateRank(assignment.lastUpdate) : undefined;
        this.#received = rank !== undefined && rank >= 1;
        controls.set(this, {
            rebind: (signal) => {
                this.#signal = signal;
            },
            lastStep: () => this.#lastStep,
            runEndHooks: () => this.#runEndHooks(),
            forgetState: () => this.#forgetState(),
            reportFailure: (reason) => this.#reportFailure(reason),
            recordOffer: (offer) => this.#recordOffer(offer),
            markCancelAccepted: (terms) => this.#markCancelAccepted(terms),
            markCancelDeclined: () => this.#markCancelDeclined(),
        });
    }

    /**
     * Aborted when a cancel is honoured, when the user accepts a cancel offer,
     * or when serving stops. Pass it to every wait.
     */
    get signal(): AbortSignal {
        return this.#signal;
    }

    /** The provider's state as last checkpointed, or its initial state. Change it through {@link checkpoint}. */
    get state(): Readonly<S> {
        return this.#state;
    }

    /**
     * Whether a cancel can still stop the session: no top-up or payment
     * request started, the provider has not reported the user's payment
     * received, and has not marked it seen with {@link markPaymentSeen}.
     */
    get cancellable(): boolean {
        const moved = Object.values(this.#journal).some(
            (entry) =>
                entry.kind === "topUp" || entry.kind === "request" || entry.kind === "paymentSeen",
        );
        return !moved && !this.#received;
    }

    /**
     * Mark that money moved on the provider's own rail before the provider
     * reports the payment received: the user confirmed a card or bank payment
     * on its screen, or part of a crypto deposit landed. It is saved before
     * this returns, and from then on a cancel no longer stops the session: it
     * is a request `onCancel` or `onCancelRequest` answers with an offer or a
     * refusal.
     */
    async markPaymentSeen(): Promise<void> {
        await this.#start(PAYMENT_SEEN_STEP, "paymentSeen");
    }

    /** Run `cleanup` when the session ends, whatever way it ends. */
    onEnd(cleanup: () => Promise<void> | void): void {
        this.#onEnd.add(cleanup);
    }

    async #runEndHooks(): Promise<void> {
        for (const cleanup of this.#onEnd) {
            try {
                await cleanup();
            } catch (error) {
                this.#log.warn("session cleanup failed", { intent: this.intent, error });
            }
        }
    }

    // ── state ────────────────────────────────────────────────────────────────

    /**
     * Store `next` in the worker's host storage, retrying transient failures
     * until it sticks. Only then does {@link state} change. Throws
     * {@link StorageFullError} when the storage is full.
     */
    async checkpoint(next: S | ((current: Readonly<S>) => S)): Promise<void> {
        await this.#save((stored) => ({
            ...stored,
            state:
                typeof next === "function"
                    ? (next as (current: Readonly<S>) => S)(stored.state)
                    : next,
        }));
    }

    /**
     * Store `change` applied to the stored fields, then apply it here. Saves
     * run one at a time, and each builds what it writes from the fields as the
     * saves before it left them, so a save that was called earlier but
     * finishes later never writes back an older state, journal or cancel.
     */
    #save(change: (stored: Stored<S>) => Stored<S>): Promise<void> {
        const run = async () => {
            const next = change({
                state: this.#state,
                journal: this.#journal,
                cancel: this.#cancel,
            });
            const value = encodeEnvelope(this.#spec, next.state, next.journal, next.cancel);
            await this.#retry(async () => {
                try {
                    await call(
                        this.#client.localStorage.write({
                            key: sessionStateKey(this.intent),
                            value,
                        }),
                        "localStorage.write",
                    );
                } catch (error) {
                    if (hostErrorTag(error) === "Full")
                        throw new StorageFullError({ cause: error });
                    throw error;
                }
            });
            this.#state = next.state;
            this.#journal = next.journal;
            this.#cancel = next.cancel;
        };
        const saved = this.#saving.then(run, run);
        this.#saving = saved.catch(() => {});
        return saved;
    }

    async #forgetState(): Promise<void> {
        await call(
            this.#client.localStorage.clear({ key: sessionStateKey(this.intent) }),
            "localStorage.clear",
        );
    }

    #journalStart(step: string, entry: JournalEntry): Promise<void> {
        return this.#save((stored) => ({
            ...stored,
            journal: { [step]: entry, ...stored.journal },
        }));
    }

    #retry<T>(
        fn: () => Promise<T>,
        attempts = this.#timing.retryAttempts,
        signal: AbortSignal = this.signal,
    ): Promise<T> {
        return retry(fn, {
            attempts,
            delayMs: this.#timing.retryBaseMs,
            maxDelayMs: this.#timing.retryMaxMs,
            signal,
        });
    }

    // ── reports ──────────────────────────────────────────────────────────────

    /**
     * Report `update`, following the core's rules:
     * - a step the core already holds is not sent again (`"already"`);
     * - transient failures are retried, then thrown so the session restarts;
     * - `NotFound` throws {@link SessionOverError}: the session ended;
     * - `OutOfOrder` on funds this session started counts as already
     *   reported, and on `Failed` once funds move as `"funds-moving"`. A
     *   payout update waits until the withdrawal's payment completes, so the
     *   core has released it, then is tried again; refused still, it counts
     *   as already reported. Any other refusal throws
     *   {@link ReportRefusedError}, a provider bug.
     */
    #send(update: FundingUpdate): Promise<ReportOutcome> {
        return this.#report(update, this.signal);
    }

    /** Runs on its own signal, since the session's may be aborted already. */
    #reportFailure(reason: FundingFailure): Promise<ReportOutcome> {
        return this.#report({ tag: "Failed", value: { reason } }, new AbortController().signal);
    }

    async #report(update: FundingUpdate, signal: AbortSignal): Promise<ReportOutcome> {
        if (coreHas(this.#lastStep, update)) return "already";
        const step = updateName(update);
        const afterRelease = isAfterRelease(update);
        let wait = this.#timing.retryBaseMs;
        let refusedOnceReleased = 0;
        for (;;) {
            try {
                await this.#retry(
                    () =>
                        call(
                            this.#client.fundingProvider.report({ intent: this.intent, update }),
                            `fundingProvider.report ${step}`,
                        ),
                    this.#timing.retryAttempts,
                    signal,
                );
                this.#noteStored(update);
                return "stored";
            } catch (error) {
                const tag = hostErrorTag(error);
                if (tag === "NotFound") throw new SessionOverError(this.intent, { cause: error });
                if (tag === "NotStarted" || tag === "InvalidDetail") {
                    throw new ReportRefusedError(tag, step);
                }
                if (tag !== "OutOfOrder") throw error;
                const settled = this.#outOfOrder(update);
                if (settled) return settled;
                if (!afterRelease) throw new ReportRefusedError("OutOfOrder", step);
                if (!this.#released) {
                    // The core takes it once it releases the withdrawal, which
                    // follows the user's payment completing, however long
                    // that takes: wait for the payment, then try again.
                    if (await this.#paymentFinal(step, signal)) {
                        wait = this.#timing.retryBaseMs;
                        continue;
                    }
                } else {
                    // Released, yet refused: the core may lag the payment a
                    // little, else it has the update from before a restart,
                    // or takes none after a payout or an accepted cancel.
                    refusedOnceReleased += 1;
                    if (refusedOnceReleased >= this.#timing.afterReleaseAttempts) return "already";
                }
                await sleep(wait, signal);
                wait = Math.min(wait * 2, this.#timing.retryMaxMs);
            }
        }
    }

    /** What an `OutOfOrder` answer means for `update`, or undefined to retry or refuse. */
    #outOfOrder(update: FundingUpdate): ReportOutcome | undefined {
        const named = namedFunds(update);
        if (named && Object.values(this.#journal).some((entry) => entry.id === named.id)) {
            this.#noteStored(update);
            return "already";
        }
        if (update.tag === "Failed" && !this.cancellable) return "funds-moving";
        return undefined;
    }

    /**
     * Follow the withdrawal's payment, the last one this session requested,
     * until it is final: `true` once it completed, so the core releases the
     * withdrawal; `false` when the session requested none, so there is
     * nothing to follow. Throws {@link ReportRefusedError} for `step` when
     * the payment failed, as the withdrawal is then never released.
     */
    async #paymentFinal(step: string, signal: AbortSignal): Promise<boolean> {
        const requests = Object.values(this.#journal).filter((entry) => entry.kind === "request");
        const payment = requests.sort((a, b) => a.at - b.at).at(-1);
        if (!payment) return false;
        const outcome = await this.#followPayment(payment.id, signal);
        if (outcome.tag === "Failed") throw new ReportRefusedError("OutOfOrder", step);
        return true;
    }

    #noteStored(update: FundingUpdate): void {
        if (isAfterRelease(update)) this.#released = true;
        const rank = updateRank(update);
        const last = this.#lastStep === undefined ? undefined : updateRank(this.#lastStep);
        if (rank !== undefined && (last === undefined || rank >= last)) this.#lastStep = update;
        if (update.tag === "In" && update.value.tag === "PaymentReceived") this.#received = true;
    }

    #inbound(step: FundingInboundUpdate): Promise<ReportOutcome> {
        return this.#send({ tag: "In", value: step });
    }

    #outbound(step: FundingOutboundUpdate): Promise<ReportOutcome> {
        return this.#send({ tag: "Out", value: step });
    }

    /** Inbound: waiting for the user to pay the provider. */
    awaitingPayment(): Promise<ReportOutcome> {
        return this.#inbound({ tag: "AwaitingPayment" });
    }

    /**
     * Inbound: the user's payment reached the provider; `finalized` once it
     * cannot be reversed, and `mismatch` when what arrived differs from what
     * was asked. From the moment this is sent the session is no longer
     * {@link cancellable}: a cancel the core forwards meanwhile is a request
     * to answer, not a reason to stop.
     */
    paymentReceived(received: {
        finalized: boolean;
        mismatch?: { asset: string; amount: bigint };
    }): Promise<ReportOutcome> {
        this.#received = true;
        return this.#inbound({ tag: "PaymentReceived", value: received });
    }

    /**
     * Converting the payment to the user's balance (In), or what was collected
     * before paying the user out, once the withdrawal is released (Out).
     */
    converting(): Promise<ReportOutcome> {
        return this.direction === "In"
            ? this.#inbound({ tag: "Converting" })
            : this.#outbound({ tag: "Converting" });
    }

    /** Inbound: name a top-up this session started. */
    #crediting(topUpId: HexString, amount: bigint): Promise<ReportOutcome> {
        return this.#inbound({ tag: "Crediting", value: { topUpId, amount } });
    }

    /** Inbound: no more top-ups follow; the core settles the session from their claims. */
    delivered(): Promise<ReportOutcome> {
        return this.#inbound({ tag: "Delivered" });
    }

    /** Inbound: where and what the user pays, shown by the host until funds move. */
    deposit(deposit: FundingDeposit): Promise<ReportOutcome> {
        return this.#inbound({ tag: "Deposit", value: { deposit } });
    }

    /** Outbound: name a payment request this session started. */
    #collecting(paymentId: HexString, amount: bigint): Promise<ReportOutcome> {
        return this.#outbound({ tag: "Collecting", value: { paymentId, amount } });
    }

    /** Outbound, once released: the payout to the user's bank, card or wallet. */
    payout(outcome: FundingPayout): Promise<ReportOutcome> {
        return this.#outbound({ tag: "Payout", value: { outcome } });
    }

    /** Outbound, once released: a payout attempt failed and is being retried. */
    payoutRetrying(): Promise<ReportOutcome> {
        return this.#outbound({ tag: "PayoutRetrying" });
    }

    /** Outbound, after a failed payout or an accepted cancel: name the top-up refunding the user. */
    #refunding(topUpId: HexString, amount: bigint): Promise<ReportOutcome> {
        return this.#outbound({ tag: "Refunding", value: { topUpId, amount } });
    }

    /** The provider's references for the session, shown in the user's history. */
    details(details: { transactionId?: string; reference?: string }): Promise<ReportOutcome> {
        return this.#send({ tag: "Details", value: details });
    }

    /**
     * What the provider is doing within the current step, for the line under
     * the host's status, such as a deposit's confirmations: `atMs` is when it
     * happened, or when it is due. The host shows the latest until the session
     * moves on. A fact the core refuses, such as a count past its total, leaves
     * the line as it was and resolves `false`.
     */
    async progress(fact: FundingFact, atMs?: number): Promise<boolean> {
        try {
            await this.#send({
                tag: "Progress",
                value: { detail: { fact, atMs: atMs === undefined ? undefined : BigInt(atMs) } },
            });
            return true;
        } catch (error) {
            if (!(error instanceof ReportRefusedError)) throw error;
            this.#log.info("progress not shown", { intent: this.intent, fact: fact.tag });
            return false;
        }
    }

    // ── cancelling after money moved ─────────────────────────────────────────

    /** The cancel offer the session made, while it is open or once the user accepted it. */
    get cancel(): SessionCancel | undefined {
        return this.#cancel === undefined ? undefined : { ...this.#cancel };
    }

    /** Saved, so a restart knows of the offer. */
    async #recordOffer(offer: CancelOffer): Promise<FundingCancelAnswer> {
        if (offer.fee < 0n || offer.refund < 0n) {
            throw new RangeError("a cancel offer's fee and refund cannot be negative");
        }
        const offered: SavedCancel = { state: "offered", ...offer };
        // An offer the user accepted meanwhile stays accepted.
        await this.#save((stored) =>
            stored.cancel?.state === "accepted" ? stored : { ...stored, cancel: offered },
        );
        return {
            tag: "Offer",
            value: {
                fee: offer.fee,
                refund: offer.refund,
                expiresAt: offer.expiresAt === undefined ? undefined : BigInt(offer.expiresAt),
            },
        };
    }

    /**
     * Wait while a cancel offer is open, so the session does not pass the
     * point the cancel would undo before the user answers: call it before
     * crediting the user, or before paying a withdrawal out. Returns once
     * there is no open offer, or the core passed on that the user declined it
     * or that it lapsed; throws {@link FundingAbortedError} when the user
     * accepted it. The core decides that an offer lapsed, not the worker's
     * clock, so this waits past `expiresAt` until the core says so.
     */
    async untilCancelDecided(): Promise<void> {
        for (;;) {
            const cancel = this.#cancel;
            if (cancel?.state === "accepted") {
                throw new FundingAbortedError("the session the user cancelled");
            }
            if (cancel === undefined) return;
            await sleep(Math.min(this.#timing.retryMaxMs, 1_000), this.signal);
        }
    }

    /** `terms` are the ones the host showed; saved, so a restart settles the cancel on them. */
    async #markCancelAccepted(terms: { fee: bigint; refund: bigint }): Promise<void> {
        const current = this.#cancel;
        if (
            current?.state === "accepted" &&
            current.fee === terms.fee &&
            current.refund === terms.refund
        ) {
            return;
        }
        const accepted: SavedCancel = { state: "accepted", fee: terms.fee, refund: terms.refund };
        await this.#save((stored) => ({ ...stored, cancel: accepted }));
    }

    async #markCancelDeclined(): Promise<boolean> {
        if (this.#cancel?.state !== "offered") return false;
        await this.#save((stored) =>
            stored.cancel?.state === "offered" ? { ...stored, cancel: undefined } : stored,
        );
        return true;
    }

    /** End the session as `Failed`. `serveFunding` reports it when the session unwinds. */
    fail(reason: FundingFailure | FailureCode): never {
        throw new FundingFailed(
            typeof reason === "string" ? ({ tag: reason } as FundingFailure) : reason,
        );
    }

    // ── funds ────────────────────────────────────────────────────────────────

    /**
     * Start, or find again, the top-up for `step`, for this session: journal
     * it, save, then ask the host. `AlreadyExists` means it started before a
     * restart, so it resolves with `resumed: true`, and so does a step started
     * before a restart that the core no longer takes, as it may have settled
     * it. Throws {@link TopUpRefusedError} for a malformed source or a zero
     * amount, and {@link SessionOverError} when the core takes no new top-up
     * for the session.
     */
    async #topUp(
        step: string,
        topUp: { amount: bigint; source: PaymentTopUpSource; into?: number },
    ): Promise<{ id: HexString; resumed: boolean }> {
        const started = Boolean(this.#journal[step]);
        const id = await this.#start(step, "topUp", topUp.amount);
        try {
            await this.#retry(() =>
                call(
                    this.#client.payment.topUp({
                        id,
                        amount: topUp.amount,
                        source: topUp.source,
                        into: topUp.into,
                        funding: this.intent,
                    }),
                    "payment.topUp",
                ),
            );
            return { id, resumed: false };
        } catch (error) {
            const tag = hostErrorTag(error);
            if (tag === "AlreadyExists") return { id, resumed: true };
            if (tag === "FundingNotServed") {
                // Started before a restart: the core may have settled what it
                // started, so its report and status decide what follows.
                if (started) return { id, resumed: true };
                throw new SessionOverError(this.intent, { cause: error });
            }
            if (tag === "InvalidSource" || tag === "InvalidAmount")
                throw new TopUpRefusedError(tag);
            throw error;
        }
    }

    /** Follow a top-up to `Claimed { finalized: true }`, `ClaimedPartially` or `NotClaimed`. */
    #followTopUp(id: HexString): Promise<TopUpOutcome> {
        return follow<HostPaymentTopUpStatusSubscribeItem, TopUpOutcome>(
            () => this.#client.payment.topUpStatusSubscribe({ request: { id } }),
            (status) => {
                if (status.tag === "Claimed")
                    return status.value.finalized ? { tag: "Claimed" } : undefined;
                if (status.tag === "ClaimedPartially") {
                    return { tag: "ClaimedPartially", actualClaimed: status.value.actualClaimed };
                }
                if (status.tag === "NotClaimed") return { tag: "NotClaimed" };
                return undefined;
            },
            this.signal,
            this.#timing,
        );
    }

    /**
     * Credit the user: start a top-up, name it in a `Crediting` report, and
     * follow it until it is final. A session credits in up to three parts,
     * the core's limit: `part` says which, 0 by default. Asked again for the
     * same part after a restart, it finds that part's top-up again; a part
     * cannot change its amount.
     */
    async credit(topUp: {
        amount: bigint;
        source: PaymentTopUpSource;
        part?: CreditPart;
    }): Promise<TopUpOutcome> {
        const part = topUp.part ?? 0;
        if (!CREDIT_PARTS.includes(part)) {
            throw new RangeError(`a session credits in parts 0 to ${CREDIT_PARTS.length - 1}`);
        }
        const { id } = await this.#topUp(`${CREDIT_STEP}/${part}`, topUp);
        await this.#crediting(id, topUp.amount);
        return this.#followTopUp(id);
    }

    /**
     * Refund a withdrawal whose payout failed, or whose cancel the user
     * accepted: start the session's one refund top-up, name it in a
     * `Refunding` report, and follow it. The core refuses a refund above what
     * the user paid, and one that is not exactly the accepted offer's
     * `refund`.
     */
    async refund(topUp: { amount: bigint; source: PaymentTopUpSource }): Promise<TopUpOutcome> {
        const { id } = await this.#topUp(REFUND_STEP, topUp);
        await this.#refunding(id, topUp.amount);
        return this.#followTopUp(id);
    }

    /**
     * Ask the user to approve a payment for `step`, for this session: journal
     * it, save, then ask the host. `AlreadyExists` resolves with
     * `resumed: true`, and so does a step started before a restart that the
     * core no longer takes, as its payment may have released the session.
     * Throws {@link PaymentRefusedError} when the user rejects it, cannot
     * cover it or leaves the prompt unanswered, and {@link SessionOverError}
     * when the core takes no new payment for the session.
     */
    async #request(
        step: string,
        payment: { amount: bigint; destination: HexString; from?: number },
    ): Promise<{ id: HexString; resumed: boolean }> {
        const started = Boolean(this.#journal[step]);
        const id = await this.#start(step, "request", payment.amount);
        try {
            await this.#retry(() =>
                call(
                    this.#client.payment.request({
                        id,
                        amount: payment.amount,
                        destination: payment.destination,
                        from: payment.from,
                        funding: this.intent,
                    }),
                    "payment.request",
                ),
            );
            return { id, resumed: false };
        } catch (error) {
            const tag = hostErrorTag(error);
            if (tag === "AlreadyExists") return { id, resumed: true };
            if (tag === "FundingNotServed") {
                // Started before a restart: the payment may have completed and
                // released the withdrawal, so its status decides what follows.
                if (started) return { id, resumed: true };
                throw new SessionOverError(this.intent, { cause: error });
            }
            if (tag === "Rejected" || tag === "InsufficientBalance" || tag === "InvalidAmount") {
                throw new PaymentRefusedError(tag);
            }
            // The user never answered the prompt in time.
            if (error instanceof HostTimeoutError) throw new PaymentRefusedError("Unanswered");
            throw error;
        }
    }

    /** Follow a payment to `Completed`, `ClaimedPartially` or `Failed`. */
    async #followPayment(id: HexString, signal: AbortSignal): Promise<PaymentOutcome> {
        const outcome = await follow<HostPaymentStatusSubscribeItem, PaymentOutcome>(
            () => this.#client.payment.statusSubscribe({ request: { id } }),
            (status) => {
                if (status.tag === "Completed") return { tag: "Completed" };
                if (status.tag === "ClaimedPartially") {
                    return { tag: "ClaimedPartially", actualClaimed: status.value.actualClaimed };
                }
                if (status.tag === "Failed") return { tag: "Failed", reason: status.value.reason };
                return undefined;
            },
            signal,
            this.#timing,
        );
        // A withdrawal's payment that completed releases it.
        if (outcome.tag !== "Failed" && this.direction === "Out") this.#released = true;
        return outcome;
    }

    /**
     * Collect from the user: request the session's one payment, name it in a
     * `Collecting` report, and follow it. A resumed session may find the
     * payment completed and the withdrawal released already, which is fine.
     * A payment the host never took, because the user never approved it,
     * throws {@link PaymentRefusedError} (`Unanswered`).
     */
    async collect(payment: { amount: bigint; destination: HexString }): Promise<PaymentOutcome> {
        const { id } = await this.#request(PAYMENT_STEP, payment);
        try {
            await this.#collecting(id, payment.amount);
        } catch (error) {
            if (error instanceof ReportRefusedError && error.tag === "NotStarted") {
                throw new PaymentRefusedError("Unanswered");
            }
            if (!(error instanceof SessionOverError)) throw error;
        }
        return this.#followPayment(id, this.signal);
    }

    /**
     * Run an external, idempotent action for `step`, such as creating an
     * onramp order, keyed by the step's id. `step` is the provider's own name
     * for it, any but the session's own (`topup/…`, `payment`, `refund`,
     * `payment-seen`). The step is journaled and saved
     * before `run` starts; after a restart, a step that started but did not
     * finish runs again with the same id (so the provider's API must treat it
     * as its idempotency key), and a finished one returns its saved result
     * without running. The result must be small and JSON-serializable.
     */
    async action<R>(step: string, run: (id: HexString) => Promise<R>): Promise<R> {
        if (isSessionStep(step)) {
            throw new RangeError(`step ${step} is the session's own; name the action otherwise`);
        }
        const entry = this.#journal[step];
        if (entry?.done) return entry.result as R;
        const id = await this.#start(step, "action");
        const result = await run(id);
        await this.#save((stored) => ({
            ...stored,
            journal: {
                ...stored.journal,
                [step]: { ...(stored.journal[step] as JournalEntry), done: true, result },
            },
        }));
        return result;
    }

    /** Journal `step` and save it, or find it again; returns its id. */
    async #start(step: string, kind: JournalEntry["kind"], amount?: bigint): Promise<HexString> {
        const existing = this.#journal[step];
        if (existing) {
            if (existing.kind !== kind || existing.amount !== amount) {
                throw new TypeError(
                    `step ${step} was started as a ${existing.kind} of ${existing.amount}; it cannot become a ${kind} of ${amount}`,
                );
            }
            return existing.id;
        }
        const entry: JournalEntry = { kind, id: deriveId(this.intent, step), at: Date.now() };
        if (amount !== undefined) entry.amount = amount;
        await this.#journalStart(step, entry);
        return entry.id;
    }

    /** Wait until Unix ms `at`. Save `at` before waiting, so a restart waits only the rest. */
    waitUntil(at: number): Promise<void> {
        return waitUntil(at, this.signal);
    }

    // ── screens ──────────────────────────────────────────────────────────────

    /**
     * Show one of the provider's frames and resolve with how it closed. The
     * host opens it at once while the user looks at the session, otherwise
     * once the user taps its notice; until then this waits. A newer frame for
     * the session replaces a waiting one, which resolves `Dismissed`.
     */
    async #presentFrame(target: FundingFrameTarget): Promise<FundingFrameOutcome> {
        try {
            const response = await this.#retry(() =>
                call(
                    this.#client.fundingProvider.presentFrame({ intent: this.intent, target }),
                    "fundingProvider.presentFrame",
                ),
            );
            return response.outcome;
        } catch (error) {
            if (hostErrorTag(error) === "NotFound")
                throw new SessionOverError(this.intent, { cause: error });
            throw error;
        }
    }

    /** Show a route of the provider's App, with `intent` added to its query. */
    presentApp(route: string, query: Record<string, string> = {}): Promise<FundingFrameOutcome> {
        const [path, existing = ""] = route.split("?", 2);
        const params = new URLSearchParams(existing);
        for (const [key, value] of Object.entries(query)) params.set(key, value);
        params.set("intent", this.intent);
        return this.#presentFrame({ tag: "App", value: { route: `${path}?${params}` } });
    }

    /**
     * Show an external https page, such as an onramp's widget. When it
     * navigates to `returnUrl` the host closes it and the result carries the
     * URL it reached, with its query parsed.
     */
    async presentPage(url: string, returnUrl?: string): Promise<PageResult> {
        checkHttps(url, "page url");
        if (returnUrl !== undefined) checkHttps(returnUrl, "return url");
        const outcome = await this.#presentFrame({ tag: "Page", value: { url, returnUrl } });
        if (outcome.tag !== "Returned") return { tag: outcome.tag };
        const reached = new URL(outcome.value.url);
        return { tag: "Returned", url: reached, params: reached.searchParams };
    }

    /**
     * Close the frame {@link presentApp} or {@link presentPage} opened, or drop one that waits to
     * open, once the provider is done with it, such as a card payment the
     * user made; that call resolves `Closed` and the host shows the session's
     * progress instead. Closing with no frame open does nothing.
     */
    async closeFrame(): Promise<void> {
        try {
            await this.#retry(() =>
                call(
                    this.#client.fundingProvider.closeFrame({ intent: this.intent }),
                    "fundingProvider.closeFrame",
                ),
            );
        } catch (error) {
            if (hostErrorTag(error) === "NotFound")
                throw new SessionOverError(this.intent, { cause: error });
            throw error;
        }
    }

    // ── accounts ─────────────────────────────────────────────────────────────

    /**
     * The account for `label` derived from host entropy, `"session/<intent>"`
     * by default. The same after a restart.
     */
    account(label = `session/${this.intent}`): Promise<EntropyAccount> {
        let account = this.#accounts.get(label);
        if (!account) {
            account = deriveEntropyAccount(this.#client, label);
            this.#accounts.set(label, account);
            account.catch(() => this.#accounts.delete(label));
        }
        return account;
    }
}
