// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * A fake funding core for testing a provider's worker, exposed through
 * `@parity/product-sdk-host/testing`.
 *
 * It calls the worker as the core does: it hands it sessions, asks it for
 * quotes, forwards the user's cancels and the user's answers to its offers,
 * and when a worker connects it hands it every session it still serves, then
 * repeats every cancel call it never heard answered. It follows the core's own
 * rules for a session: which reports may come next, which funds a report may
 * name and which session funds may start for, when a withdrawal is released,
 * what a provider may report after that, and what a cancel does before and
 * after money moved, offers and their lapsing included. Unlike the real core
 * it settles at once: an inbound session is delivered as soon as `Delivered`
 * is reported, and a withdrawal is released as soon as its payment is named,
 * each from the status scripts the options set.
 *
 * It can also crash the worker right after the host took one of its calls,
 * which is how {@link resumeAtEveryCheckpoint} checks that a provider resumes
 * from every point without moving funds twice.
 *
 * @module
 */
import type {
    FundingAssignment,
    FundingCancelAnswer,
    FundingCancelDecision,
    FundingDetail,
    FundingDirection,
    FundingFailure,
    FundingFrameOutcome,
    FundingFrameTarget,
    FundingQuote,
    FundingQuoteAnswer,
    FundingQuoteAsk,
    FundingUpdate,
    HexString,
    HostInitiatedRequestHandler,
    HostPaymentStatusSubscribeItem,
    HostPaymentTopUpStatusSubscribeItem,
    Subscription,
} from "@parity/truapi";
import { SubscriptionError } from "@parity/truapi";
import { blake2b256 } from "@parity/product-sdk-crypto";
import { ResultAsync, errAsync, okAsync } from "neverthrow";

import { makeObservable } from "../fake-observable.js";
import { createFakeTruApiClient } from "../testing.js";
import { fromHex, toHex } from "../truapi.js";
import type { FundingClient } from "./client.js";
import { fitsDirection, isAfterRelease, namedFunds, updateName, updateRank } from "./order.js";
import { serveFunding, type FundingProviderHandlers } from "./serve.js";
import type { FundingTiming } from "./session.js";
import type { SavedStateSpec } from "./state.js";

/** Calls a worker makes that the fake records and can crash after. */
export type FakeFundingCall =
    | "save"
    | "report"
    | "presentFrame"
    | "closeFrame"
    | "topUp"
    | "request";

/** Options for {@link createFakeFundingHost}. */
export interface FakeFundingHostOptions {
    /** Statuses a top-up goes through. Default `Detecting`, `Claiming`, `Claimed { finalized: true }`. */
    topUpStatus?: (id: HexString) => HostPaymentTopUpStatusSubscribeItem[];
    /** Statuses a payment goes through. Default `Processing`, `Completed`. */
    paymentStatus?: (id: HexString) => HostPaymentStatusSubscribeItem[];
    /**
     * How each frame closes. Default `Closed` at once. `"open"` keeps it open
     * until `closeFrame` closes it (`Closed`) or a newer frame replaces it
     * (`Dismissed`).
     */
    frame?: (target: FundingFrameTarget) => FundingFrameOutcome | "open";
    /**
     * How long after the host takes a payment request its final status comes,
     * and with it the withdrawal's release. Default 0: at once.
     */
    paymentDelayMs?: number;
    /**
     * Hold a call's answer, and what it does, for the milliseconds this
     * returns, as a slow host would. Default: none held.
     */
    delay?: (call: FakeFundingCall, request: unknown) => number | undefined;
    /** Answer a call with a domain error instead, `times` times (default once). */
    faults?: Array<{
        call: FakeFundingCall;
        answer: string;
        times?: number;
        when?: (request: unknown) => boolean;
    }>;
    /** Crash the worker right after the host took the `index`-th call (from 1) this returns true for. */
    crashAfter?: (call: FakeFundingCall, request: unknown, index: number) => boolean;
    /** Entropy for a context. Default `blake2b-256(context)`. */
    entropy?: (context: HexString) => HexString;
    /** How long the core waits for the worker to answer a call. Default 1 s. */
    callTimeoutMs?: number;
    /** Wait before handing the worker its sessions again after a call went unanswered. Default 5 ms. */
    catchUpRetryMs?: number;
    /**
     * Whether an offer lapses on its own at its `expiresAt`, as the core's
     * alarm does. Default true; false leaves it open until
     * `confirmCancel`, which then finds it lapsed.
     */
    lapseOffers?: boolean;
}

/** Where the user's cancel of a session stands, as the core's `FundingCancel`. */
export type FakeFundingCancel =
    | { tag: "Requested" }
    | { tag: "Refused"; reason: string }
    | { tag: "Offered"; fee: bigint; refund: bigint; expiresAt?: bigint }
    | { tag: "Accepted"; fee: bigint; refund: bigint }
    | { tag: "Overtaken"; fee: bigint; refund: bigint }
    | { tag: "Declined" };

/** What a cancel did, as the core's `CancelOutcome`. */
export type FakeCancelOutcome = "Ended" | "Requested" | "Pending" | "TooLate" | "Refused";

/** What the user's answer to an offer did, as the core's `CancelConfirmation`. */
export type FakeCancelConfirmation = "Accepted" | "Declined" | "Lapsed" | "TooLate" | "NoOffer";

/** A session as the fake core holds it. */
export interface FakeFundingSession {
    intent: string;
    direction: FundingDirection;
    amount?: bigint;
    quote?: FundingQuote;
    stage:
        | { tag: "Open" }
        | { tag: "Failed"; reason: FundingFailure }
        | { tag: "Delivered"; credited: bigint }
        | { tag: "Released"; debited: bigint };
    /** Every report stored, in order, but `Progress`. */
    updates: FundingUpdate[];
    /** The latest `Progress` the provider reported. */
    detail?: FundingDetail;
    /** Funds the provider started for the session, and whether a report named them. */
    started: Array<{ id: HexString; amount: bigint; named: boolean }>;
    refund?: { id: HexString; amount: bigint; refunded?: bigint };
    cancel?: FakeFundingCancel;
}

/** One call the worker made and how the fake answered. */
export interface FakeFundingLogEntry {
    call: FakeFundingCall;
    request: unknown;
    /** `"ok"`, or the error tag it was answered with. */
    answer: string;
}

/** A fake funding core. */
export interface FakeFundingHost {
    /**
     * A fresh connection for a worker. Once the worker registers its
     * handlers, the core hands it every session it serves. A crash ends every
     * earlier connection: their calls are refused and their handlers dropped.
     */
    connect(): FundingClient;
    /** Assign a session to the provider, as when the user chooses it; returns the intent. */
    assign(session: {
        direction: FundingDirection;
        intent?: string;
        amount?: bigint;
        quote?: FundingQuote;
    }): string;
    /** Ask the provider for a quote; resolves with its answer, or `"timeout"` after `timeoutMs`. */
    ask(ask: FundingQuoteAsk, timeoutMs?: number): Promise<FundingQuoteAnswer | "timeout">;
    /**
     * Cancel at the user's request, under the core's rules: before money
     * moved the provider is asked and a second cancel ends the session; after,
     * the cancel is a request the provider answers; a top-up whose credit
     * started is too late to cancel.
     */
    cancel(intent: string): FakeCancelOutcome;
    /** The user's answer to the provider's cancel offer. An offer past its expiry lapses. */
    confirmCancel(intent: string, accept: boolean): FakeCancelConfirmation;
    /** The session as the core holds it now. */
    session(intent: string): FakeFundingSession | undefined;
    /** Resolve once the provider has no more work on the session, or throw after `timeoutMs`. */
    settled(intent: string, timeoutMs?: number): Promise<FakeFundingSession>;
    /** End the worker's connection now, as a crash or kill would. */
    crash(): void;
    /** Run `fn` when the fake crashes the worker. */
    onCrash(fn: () => void): void;
    /** Every call the workers made, in order. */
    readonly log: ReadonlyArray<FakeFundingLogEntry>;
    /** Top-ups and payment requests the host took, by id. */
    readonly funds: ReadonlyMap<HexString, { kind: "topUp" | "request"; amount: bigint }>;
}

const domainError = (tag: string, value?: unknown) =>
    errAsync({
        tag: "Domain",
        value: { tag: "V1", value: value === undefined ? { tag } : { tag, value } },
    } as never);

type Rejection = "NotFound" | "OutOfOrder" | "NotStarted" | "InvalidDetail";

const inner = (update: FundingUpdate): string | undefined =>
    update.tag === "In" || update.tag === "Out" ? update.value.tag : undefined;

/** The core's rules for one session. */
class Core {
    constructor(readonly session: FakeFundingSession) {}

    get terminal(): boolean {
        return this.session.stage.tag !== "Open";
    }

    lastStep(): FundingUpdate | undefined {
        return [...this.session.updates]
            .reverse()
            .find((update) => updateRank(update) !== undefined);
    }

    fundsMoving(): boolean {
        return this.session.updates.some((u) => namedFunds(u) !== undefined);
    }

    /** Funds started for the session, named or not: from then the provider cannot fail it. */
    fundsStarted(): boolean {
        return this.session.started.length > 0 || this.fundsMoving();
    }

    /** Money moved: funds started, or the provider saw the user's payment. */
    moneyMoved(): boolean {
        return (
            this.fundsStarted() || this.session.updates.some((u) => inner(u) === "PaymentReceived")
        );
    }

    cancelAccepted(): boolean {
        return this.session.cancel?.tag === "Accepted";
    }

    payout() {
        for (const u of this.session.updates) {
            if (u.tag === "Out" && u.value.tag === "Payout") return u.value.value.outcome;
        }
        return undefined;
    }

    awaitsRefund(): boolean {
        return (
            this.session.stage.tag === "Released" &&
            this.session.refund === undefined &&
            (this.payout()?.tag === "Failed" || this.cancelAccepted())
        );
    }

    /** A released withdrawal whose payout outcome is not reported, or whose refund is not settled. */
    awaitsProvider(): boolean {
        if (this.session.stage.tag !== "Released") return false;
        if (this.session.refund) return this.session.refund.refunded === undefined;
        return this.payout()?.tag !== "PaidOut";
    }

    servesProvider(): boolean {
        return !this.terminal || this.awaitsProvider();
    }

    follows(update: FundingUpdate): boolean {
        if (!fitsDirection(update, this.session.direction)) return false;
        const lastStep = this.lastStep();
        const last = lastStep ? updateRank(lastStep) : undefined;
        const rank = updateRank(update);
        const below = (a: number | undefined, b: number | undefined) => (a ?? -1) < (b ?? -1);
        const topUps = this.session.updates.flatMap((u) =>
            u.tag === "In" && u.value.tag === "Crediting" ? [u.value.value.topUpId] : [],
        );
        if (update.tag === "Details") return true;
        if (update.tag === "Failed") return !this.fundsStarted();
        if (update.tag === "In") {
            const step = update.value;
            if (step.tag === "Deposit") return !this.fundsMoving();
            if (step.tag === "Crediting") {
                return (
                    (last ?? -1) <= (rank ?? -1) &&
                    topUps.length < 3 &&
                    !topUps.includes(step.value.topUpId)
                );
            }
            if (step.tag === "Delivered") return below(last, rank) && topUps.length > 0;
        }
        return below(last, rank);
    }

    /** Whether a `Progress` fact fits the session. */
    fits(detail: FundingDetail): boolean {
        const fact = detail.fact;
        switch (fact.tag) {
            case "Confirmations":
                return fact.value.required > 0 && fact.value.done <= fact.value.required;
            case "Parts":
                return fact.value.total > 0 && fact.value.done <= fact.value.total;
            case "SentByBank":
                return this.session.direction === "In";
            case "Attempt":
                return (
                    fact.value.n > 0 &&
                    (fact.value.of === undefined || fact.value.of >= fact.value.n)
                );
            case "Other":
                return fact.value.text.length > 0 && !/[\r\n]/.test(fact.value.text);
            default:
                return true;
        }
    }

    /** Store `update`, or the reason the core refuses it. */
    report(update: FundingUpdate): Rejection | undefined {
        if (update.tag === "Progress") {
            if (!this.servesProvider()) return "NotFound";
            if (!this.fits(update.value.detail)) return "InvalidDetail";
            this.session.detail = update.value.detail;
            return undefined;
        }
        if (isAfterRelease(update) && update.tag === "Out") {
            if (!this.terminal) return "OutOfOrder";
            if (this.session.stage.tag !== "Released") return "NotFound";
            const step = update.value;
            if (step.tag === "Refunding") {
                const { stage, cancel } = this.session;
                const fits =
                    cancel?.tag === "Accepted"
                        ? step.value.amount === cancel.refund
                        : stage.tag === "Released" && step.value.amount <= stage.debited;
                if (!this.awaitsRefund() || !fits) return "OutOfOrder";
                const record = this.unnamed(step.value.topUpId, step.value.amount);
                if (!record) return "NotStarted";
                record.named = true;
                this.session.refund = { id: step.value.topUpId, amount: step.value.amount };
            } else {
                const lands = step.tag === "Payout";
                const converting = this.session.updates.some(
                    (u) => u.tag === "Out" && u.value.tag === "Converting",
                );
                if (
                    this.payout() ||
                    (this.cancelAccepted() && !lands) ||
                    (step.tag === "Converting" && converting)
                ) {
                    return "OutOfOrder";
                }
                // A payout that lands although the user accepted a cancel won the race.
                const cancel = this.session.cancel;
                if (step.tag === "Payout" && step.value.outcome.tag === "PaidOut") {
                    this.session.cancel =
                        cancel?.tag === "Accepted"
                            ? { tag: "Overtaken", fee: cancel.fee, refund: cancel.refund }
                            : undefined;
                }
            }
            this.session.updates.push(update);
            if (this.session.cancel?.tag === "Refused") this.session.cancel = undefined;
            return undefined;
        }
        if (update.tag === "Details" && this.awaitsProvider()) {
            this.session.updates.push(update);
            return undefined;
        }
        if (this.terminal) return "NotFound";
        if (!this.follows(update)) return "OutOfOrder";
        if (
            update.tag === "Failed" &&
            this.session.direction === "In" &&
            this.cancelAccepted() &&
            update.value.reason.tag !== "Refunded"
        ) {
            return "InvalidDetail";
        }
        const named = namedFunds(update);
        if (named) {
            const record = this.unnamed(named.id as HexString, named.amount);
            if (!record) return "NotStarted";
            record.named = true;
        }
        if (update.tag === "Failed")
            this.session.stage = { tag: "Failed", reason: update.value.reason };
        this.session.updates.push(update);
        const cancel = this.session.cancel?.tag;
        if (this.terminal || cancel === "Declined" || cancel === "Refused") {
            this.session.cancel = undefined;
        }
        return undefined;
    }

    unnamed(id: HexString, amount: bigint) {
        return this.session.started.find((r) => r.id === id && !r.named && r.amount === amount);
    }

    /** Whether the session takes funds moving in `direction`. */
    takes(direction: FundingDirection): boolean {
        return (
            (!this.terminal && this.session.direction === direction) ||
            (direction === "In" && this.awaitsRefund())
        );
    }

    cancel(): FakeCancelOutcome {
        if (
            !this.servesProvider() ||
            this.payout()?.tag === "Failed" ||
            this.session.refund !== undefined
        ) {
            return "Refused";
        }
        if (!this.moneyMoved()) {
            if (this.session.cancel !== undefined) {
                this.fail({ tag: "Cancelled" });
                return "Ended";
            }
            this.session.cancel = { tag: "Requested" };
            return "Requested";
        }
        if (this.session.direction === "In" && this.fundsStarted()) return "TooLate";
        const current = this.session.cancel?.tag;
        if (current === "Requested" || current === "Offered" || current === "Accepted")
            return "Pending";
        if (current === "Overtaken") return "TooLate";
        this.session.cancel = { tag: "Requested" };
        return "Requested";
    }

    /** Whether the provider may offer to cancel on these terms. */
    offerFits(fee: bigint, refund: bigint): boolean {
        const { direction, stage, amount } = this.session;
        let cap: bigint | undefined;
        if (direction === "In") {
            if (this.fundsStarted()) return false;
            cap = amount;
        } else {
            if (stage.tag !== "Released" || this.payout() || this.session.refund) return false;
            cap = stage.debited;
        }
        return cap === undefined || fee + refund <= cap;
    }

    /** Take the provider's answer to the user's cancel. */
    answerCancel(answer: FundingCancelAnswer): void {
        if (!this.servesProvider() || this.session.cancel?.tag !== "Requested") return;
        if (answer.tag === "Stopped" && !this.moneyMoved()) {
            this.fail({ tag: "Cancelled" });
        } else if (
            answer.tag === "Offer" &&
            this.offerFits(answer.value.fee, answer.value.refund)
        ) {
            this.session.cancel = { tag: "Offered", ...answer.value };
        } else if (answer.tag === "Refused") {
            this.session.cancel = { tag: "Refused", reason: answer.value.reason };
        } else {
            this.session.cancel = { tag: "Refused", reason: "" };
        }
    }

    confirmCancel(accept: boolean, nowMs: number): FakeCancelConfirmation {
        const offer = this.session.cancel;
        if (!this.servesProvider() || offer?.tag !== "Offered") return "NoOffer";
        if (offer.expiresAt !== undefined && BigInt(nowMs) >= offer.expiresAt) {
            this.session.cancel = { tag: "Declined" };
            return "Lapsed";
        }
        if (!accept) {
            this.session.cancel = { tag: "Declined" };
            return "Declined";
        }
        if (this.session.direction === "In" && this.fundsStarted()) {
            this.session.cancel = { tag: "Declined" };
            return "TooLate";
        }
        this.session.cancel = { tag: "Accepted", fee: offer.fee, refund: offer.refund };
        return "Accepted";
    }

    /** The provider heard the user's answer: a decline is then done with. */
    cancelSettled(decision: FundingCancelDecision): void {
        if (decision.tag === "Declined" && this.session.cancel?.tag === "Declined") {
            this.session.cancel = undefined;
        }
    }

    /** What the provider still has to hear about the user's cancel when its worker connects. */
    pendingCancelCall():
        | { tag: "Cancel" }
        | { tag: "Settle"; decision: FundingCancelDecision }
        | undefined {
        const cancel = this.session.cancel;
        switch (cancel?.tag) {
            case "Requested":
                return { tag: "Cancel" };
            case "Accepted":
                return {
                    tag: "Settle",
                    decision: {
                        tag: "Accepted",
                        value: { fee: cancel.fee, refund: cancel.refund },
                    },
                };
            case "Declined":
                return { tag: "Settle", decision: { tag: "Declined" } };
            default:
                return undefined;
        }
    }

    fail(reason: FundingFailure): void {
        if (this.terminal) return;
        this.session.stage = { tag: "Failed", reason };
        this.session.cancel = undefined;
    }

    assignment(): FundingAssignment {
        const { intent, direction, amount, quote } = this.session;
        return { intent, direction, amount, quote, lastUpdate: this.lastStep() };
    }
}

/** The final status of a script, or undefined for an empty one. */
const finalOf = <T>(items: T[]): T | undefined => items[items.length - 1];

/** A handler's answer, as the core reads it. */
type Answer<T> = { isOk(): boolean; isErr(): boolean } & ({ value: T } | { error: unknown });

/** The handlers a connected worker registered. */
interface Link {
    generation: number;
    quote?: HostInitiatedRequestHandler<{ ask: FundingQuoteAsk }, FundingQuoteAnswer, unknown>;
    assign?: HostInitiatedRequestHandler<{ session: FundingAssignment }, undefined, unknown>;
    cancel?: HostInitiatedRequestHandler<{ intent: string }, FundingCancelAnswer, unknown>;
    settle?: HostInitiatedRequestHandler<
        { intent: string; decision: FundingCancelDecision },
        undefined,
        unknown
    >;
}

/**
 * A fake funding core and host for a provider's worker. Connect the worker
 * with `serveFunding(handlers, { client: host.connect(), … })`.
 *
 * @example
 * ```ts
 * import { createFakeFundingHost } from "@parity/product-sdk-host/testing";
 *
 * const host = createFakeFundingHost();
 * const intent = host.assign({ direction: "In", amount: 50n });
 * serveFunding(handlers, { client: host.connect(), state: SPEC });
 * const session = await host.settled(intent);
 * expect(session.stage.tag).toBe("Delivered");
 * ```
 */
export function createFakeFundingHost(options: FakeFundingHostOptions = {}): FakeFundingHost {
    const base = createFakeTruApiClient();
    const sessions = new Map<string, Core>();
    const funds = new Map<HexString, { kind: "topUp" | "request"; amount: bigint }>();
    const log: FakeFundingLogEntry[] = [];
    const faults = (options.faults ?? []).map((fault) => ({ ...fault, left: fault.times ?? 1 }));
    const crashHandlers = new Set<() => void>();
    const watchers = new Set<() => void>();
    /** Closes the frame each session has open, when `frame` keeps it open. */
    const openFrames = new Map<string, (outcome: FundingFrameOutcome) => void>();
    /** When each payment's final status comes, under `paymentDelayMs`. */
    const paymentFinalAt = new Map<HexString, number>();
    const callTimeoutMs = options.callTimeoutMs ?? 1_000;
    const catchUpRetryMs = options.catchUpRetryMs ?? 5;
    let generation = 0;
    let effects = 0;
    let nextIntent = 0;
    let link: Link | undefined;
    let catchingUp = false;
    let catchUpAgain = false;
    let catchUpTimer: ReturnType<typeof setTimeout> | undefined;

    const notify = () => {
        for (const watcher of [...watchers]) watcher();
    };

    const crash = () => {
        generation += 1;
        link = undefined;
        for (const handler of crashHandlers) handler();
    };

    /** Answer a worker's call: a fault if one applies, else run it; log it; crash after it if asked. */
    function answer<T>(
        gen: number,
        call: FakeFundingCall,
        request: unknown,
        run: () => { ok: T } | { error: string; value?: unknown },
    ): ResultAsync<T, never> {
        const held = options.delay?.(call, request);
        if (held) {
            return ResultAsync.fromSafePromise(
                new Promise<void>((resolve) => setTimeout(resolve, held)),
            ).andThen(() => answerNow(gen, call, request, run));
        }
        return answerNow(gen, call, request, run);
    }

    function answerNow<T>(
        gen: number,
        call: FakeFundingCall,
        request: unknown,
        run: () => { ok: T } | { error: string; value?: unknown },
    ): ResultAsync<T, never> {
        if (gen !== generation) return errAsync({ tag: "Denied" } as never);
        const fault = faults.find(
            (f) => f.call === call && f.left > 0 && (f.when?.(request) ?? true),
        );
        if (fault) fault.left -= 1;
        const outcome = fault ? { error: fault.answer } : run();
        log.push({ call, request, answer: "ok" in outcome ? "ok" : outcome.error });
        notify();
        effects += 1;
        if (options.crashAfter?.(call, request, effects)) {
            crash();
            return errAsync({ tag: "Denied" } as never);
        }
        return "ok" in outcome ? okAsync(outcome.ok) : domainError(outcome.error, outcome.value);
    }

    /**
     * Call the connected worker and take its one answer, or `undefined` when
     * it is not connected, errs, throws, goes away or does not answer in time.
     */
    async function callWorker<Request, Response>(
        pick: (link: Link) => HostInitiatedRequestHandler<Request, Response, unknown> | undefined,
        request: Request,
    ): Promise<{ value: Response } | undefined> {
        const current = link;
        const handler = current && pick(current);
        if (!current || !handler) return undefined;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = (await Promise.race([
                Promise.resolve(handler(request, { signal: controller.signal })),
                new Promise<undefined>((resolve) => {
                    timer = setTimeout(() => resolve(undefined), callTimeoutMs);
                }),
            ])) as Answer<Response> | undefined;
            if (!result || current.generation !== generation || !result.isOk()) return undefined;
            return { value: (result as { value: Response }).value };
        } catch {
            return undefined;
        } finally {
            clearTimeout(timer);
            controller.abort();
        }
    }

    /** Hand the worker `core`'s session. Returns whether it took it. */
    const putAssign = async (core: Core) =>
        (await callWorker((l) => l.assign, { session: core.assignment() })) !== undefined;

    /** Ask the worker to stop `core`'s session and take its answer. Returns whether it answered. */
    const putCancel = async (core: Core) => {
        const answered = await callWorker((l) => l.cancel, { intent: core.session.intent });
        if (!answered) return false;
        core.answerCancel(answered.value);
        lapseLater(core);
        notify();
        return true;
    };

    /** Tell the worker the user's answer to its offer. Returns whether it heard it. */
    const putSettle = async (core: Core, decision: FundingCancelDecision) => {
        const heard = await callWorker((l) => l.settle, {
            intent: core.session.intent,
            decision,
        });
        if (!heard) return false;
        core.cancelSettled(decision);
        notify();
        return true;
    };

    /** Hand the connected worker every session it serves, then every cancel call it owes an answer to. */
    const catchUp = async () => {
        if (catchingUp) {
            catchUpAgain = true;
            return;
        }
        catchingUp = true;
        let answered = true;
        try {
            const served = [...sessions.values()].filter((core) => core.servesProvider());
            for (const core of served) answered = (await putAssign(core)) && answered;
            for (const core of served) {
                const pending = core.pendingCancelCall();
                if (pending?.tag === "Cancel") answered = (await putCancel(core)) && answered;
                if (pending?.tag === "Settle")
                    answered = (await putSettle(core, pending.decision)) && answered;
            }
        } finally {
            catchingUp = false;
        }
        if (!answered) catchUpLater();
        if (catchUpAgain) {
            catchUpAgain = false;
            void catchUp();
        }
    };

    /** Hand the worker its sessions again a little later, after a call went unanswered. */
    const catchUpLater = () => {
        if (catchUpTimer !== undefined || !link) return;
        catchUpTimer = setTimeout(() => {
            catchUpTimer = undefined;
            void catchUp();
        }, catchUpRetryMs);
    };

    const topUpStatuses = (id: HexString): HostPaymentTopUpStatusSubscribeItem[] =>
        options.topUpStatus?.(id) ?? [
            { tag: "Detecting" },
            { tag: "Claiming" },
            { tag: "Claimed", value: { finalized: true } },
        ];
    const paymentStatuses = (id: HexString): HostPaymentStatusSubscribeItem[] =>
        options.paymentStatus?.(id) ?? [{ tag: "Processing" }, { tag: "Completed" }];

    /** Credited by a top-up's final status. */
    const claimed = (id: HexString, amount: bigint): bigint => {
        const final = finalOf(topUpStatuses(id));
        if (final?.tag === "Claimed") return amount;
        if (final?.tag === "ClaimedPartially") return final.value.actualClaimed;
        return 0n;
    };

    /** Settle what a stored report decides, as the core does once the statuses are final. */
    const settle = (core: Core, update: FundingUpdate) => {
        const session = core.session;
        const step = update.tag === "In" || update.tag === "Out" ? update.value : undefined;
        if (step?.tag === "Delivered") {
            const credited = session.started
                .filter((r) => r.named)
                .reduce((sum, r) => sum + claimed(r.id, r.amount), 0n);
            session.stage =
                credited > 0n
                    ? { tag: "Delivered", credited }
                    : {
                          tag: "Failed",
                          reason: {
                              tag: "Other",
                              value: {
                                  code: "not_claimed",
                                  message: "Nothing reached your balance",
                              },
                          },
                      };
        } else if (step?.tag === "Collecting") {
            const left = (paymentFinalAt.get(step.value.paymentId) ?? 0) - Date.now();
            if (left > 0) {
                setTimeout(() => {
                    if (core.session.stage.tag !== "Open") return;
                    settle(core, update);
                    notify();
                }, left);
                return;
            }
            const final = finalOf(paymentStatuses(step.value.paymentId));
            if (final?.tag === "Completed")
                session.stage = { tag: "Released", debited: step.value.amount };
            else if (final?.tag === "ClaimedPartially") {
                session.stage = { tag: "Released", debited: final.value.actualClaimed };
            } else if (final?.tag === "Failed") {
                session.stage = {
                    tag: "Failed",
                    reason: {
                        tag: "Other",
                        value: { code: "payment_failed", message: final.value.reason },
                    },
                };
            }
            if (!core.servesProvider()) session.cancel = undefined;
        } else if (step?.tag === "Refunding" && session.refund) {
            session.refund.refunded = claimed(step.value.topUpId, step.value.amount);
        }
    };

    /** Decline an offer when it lapses, as the core's alarm does, and tell the worker. */
    const lapseLater = (core: Core) => {
        const offer = core.session.cancel;
        if (options.lapseOffers === false) return;
        if (offer?.tag !== "Offered" || offer.expiresAt === undefined) return;
        const expiresAt = offer.expiresAt;
        setTimeout(
            () => {
                const current = core.session.cancel;
                if (current?.tag !== "Offered" || current.expiresAt !== expiresAt) return;
                core.session.cancel = { tag: "Declined" };
                notify();
                void putSettle(core, { tag: "Declined" }).then((heard) => {
                    if (!heard) catchUpLater();
                });
            },
            Math.max(0, Number(expiresAt) - Date.now()),
        );
    };

    /** Record funds a worker starts for session `intent`, as the core does before the host is asked. */
    const startFunds = (
        kind: "topUp" | "request",
        request: { id: HexString; amount: bigint; funding?: string },
    ): { ok: undefined } | { error: string } => {
        if (request.amount === 0n) return { error: "InvalidAmount" };
        const direction: FundingDirection = kind === "topUp" ? "In" : "Out";
        if (request.funding === undefined) {
            if (funds.has(request.id)) return { error: "AlreadyExists" };
            funds.set(request.id, { kind, amount: request.amount });
            return { ok: undefined };
        }
        const core = sessions.get(request.funding);
        if (!core?.takes(direction)) return { error: "FundingNotServed" };
        const elsewhere = [...sessions.values()].some(
            (other) => other !== core && other.session.started.some((r) => r.id === request.id),
        );
        if (elsewhere) return { error: "AlreadyExists" };
        const recorded = core.session.started.find((r) => r.id === request.id);
        if (recorded) return { error: "AlreadyExists" };
        if (core.session.started.length >= 3) return { error: "FundingNotServed" };
        if (funds.has(request.id)) return { error: "AlreadyExists" };
        core.session.started.push({ id: request.id, amount: request.amount, named: false });
        funds.set(request.id, { kind, amount: request.amount });
        if (kind === "request" && options.paymentDelayMs) {
            paymentFinalAt.set(request.id, Date.now() + options.paymentDelayMs);
        }
        return { ok: undefined };
    };

    function statusStream<Item>(
        gen: number,
        items: Item[] | undefined,
        notFound: string,
        finalAt?: number,
    ) {
        return makeObservable<Item, unknown>((observer) => {
            let open = true;
            let timer: ReturnType<typeof setTimeout> | undefined;
            queueMicrotask(() => {
                if (!open || gen !== generation) return;
                const left = (finalAt ?? 0) - Date.now();
                if (items !== undefined && left > 0) {
                    // The final status comes later: the rest now.
                    for (const item of items.slice(0, -1)) if (open) observer?.next?.(item);
                    const final = items.at(-1);
                    timer = setTimeout(() => {
                        if (open && gen === generation && final !== undefined) {
                            observer?.next?.(final);
                        }
                    }, left);
                    return;
                }
                if (items === undefined) {
                    observer?.error?.(
                        new SubscriptionError(notFound, {
                            reason: {
                                tag: "Domain",
                                value: { tag: "V1", value: { tag: notFound } },
                            },
                        }),
                    );
                    return;
                }
                for (const item of items) if (open) observer?.next?.(item);
            });
            return {
                unsubscribe: () => {
                    open = false;
                    clearTimeout(timer);
                },
                subscriptionId: "fake-status",
            } satisfies Subscription;
        });
    }

    const host: FakeFundingHost = {
        connect() {
            const gen = generation;
            const own: Link = { generation: gen };
            /** Register one of the worker's handlers; the first one connects the worker. */
            const register = <K extends Exclude<keyof Link, "generation">>(
                key: K,
                handler: NonNullable<Link[K]>,
            ) => {
                if (gen === generation) {
                    own[key] = handler;
                    if (link !== own) {
                        link = own;
                        queueMicrotask(() => void catchUp());
                    }
                }
                return {
                    unsubscribe: () => {
                        if (own[key] === handler) own[key] = undefined;
                        if (link === own && !own.quote && !own.assign && !own.cancel && !own.settle)
                            link = undefined;
                    },
                };
            };
            const client = {
                localStorage: {
                    ...base.localStorage,
                    write: (request: { key: string; value: HexString }) =>
                        answer(gen, "save", request, () => {
                            void base.localStorage.write(request);
                            return { ok: undefined };
                        }),
                },
                entropy: {
                    derive: ({ context }: { context: HexString }) =>
                        gen !== generation
                            ? errAsync({ tag: "Denied" } as never)
                            : okAsync({
                                  entropy:
                                      options.entropy?.(context) ??
                                      toHex(blake2b256(fromHex(context))),
                              }),
                },
                worker: {
                    beginOperation: () => okAsync({ id: 1 }),
                    endOperation: () => okAsync(undefined),
                },
                fundingProvider: {
                    onQuote: (handler: NonNullable<Link["quote"]>) => register("quote", handler),
                    onAssign: (handler: NonNullable<Link["assign"]>) => register("assign", handler),
                    onCancel: (handler: NonNullable<Link["cancel"]>) => register("cancel", handler),
                    onSettleCancel: (handler: NonNullable<Link["settle"]>) =>
                        register("settle", handler),
                    report: ({ intent, update }: { intent: string; update: FundingUpdate }) =>
                        answer(gen, "report", { intent, update }, () => {
                            const core = sessions.get(intent);
                            if (!core) return { error: "NotFound" };
                            const refused = core.report(update);
                            if (refused) return { error: refused };
                            settle(core, update);
                            return { ok: undefined };
                        }),
                    presentFrame: ({
                        intent,
                        target,
                    }: { intent: string; target: FundingFrameTarget }) =>
                        answer<FundingFrameOutcome | "open">(
                            gen,
                            "presentFrame",
                            { intent, target },
                            () => {
                                if (!sessions.get(intent)?.servesProvider())
                                    return { error: "NotFound" };
                                return { ok: options.frame?.(target) ?? { tag: "Closed" } };
                            },
                        ).andThen((shown) => {
                            if (shown !== "open") return okAsync({ outcome: shown });
                            openFrames.get(intent)?.({ tag: "Dismissed" });
                            return ResultAsync.fromSafePromise(
                                new Promise<FundingFrameOutcome>((resolve) =>
                                    openFrames.set(intent, (outcome) => {
                                        openFrames.delete(intent);
                                        resolve(outcome);
                                    }),
                                ),
                            ).map((outcome) => ({ outcome }));
                        }),
                    closeFrame: ({ intent }: { intent: string }) =>
                        answer(gen, "closeFrame", { intent }, () => {
                            if (!sessions.get(intent)?.servesProvider())
                                return { error: "NotFound" };
                            openFrames.get(intent)?.({ tag: "Closed" });
                            return { ok: undefined };
                        }),
                },
                payment: {
                    topUp: (request: { id: HexString; amount: bigint; funding?: string }) =>
                        answer(gen, "topUp", request, () => startFunds("topUp", request)),
                    request: (request: { id: HexString; amount: bigint; funding?: string }) =>
                        answer(gen, "request", request, () => startFunds("request", request)),
                    topUpStatusSubscribe: ({ request: { id } }: { request: { id: HexString } }) =>
                        statusStream(
                            gen,
                            funds.get(id)?.kind === "topUp" ? topUpStatuses(id) : undefined,
                            "TopUpNotFound",
                        ),
                    statusSubscribe: ({ request: { id } }: { request: { id: HexString } }) =>
                        statusStream(
                            gen,
                            funds.get(id)?.kind === "request" ? paymentStatuses(id) : undefined,
                            "PaymentNotFound",
                            paymentFinalAt.get(id),
                        ),
                    balanceSubscribe: () => statusStream(gen, [], "Unknown"),
                },
            };
            return client as unknown as FundingClient;
        },
        assign(session) {
            nextIntent += 1;
            const intent = session.intent ?? `intent-${nextIntent}`;
            const core = new Core({
                intent,
                direction: session.direction,
                amount: session.amount,
                quote: session.quote,
                stage: { tag: "Open" },
                updates: [],
                started: [],
            });
            sessions.set(intent, core);
            void putAssign(core).then((taken) => {
                if (!taken) catchUpLater();
            });
            return intent;
        },
        async ask(ask, timeoutMs = 1_000) {
            const timeout = new Promise<"timeout">((resolve) =>
                setTimeout(() => resolve("timeout"), timeoutMs),
            );
            const answered = await Promise.race([callWorker((l) => l.quote, { ask }), timeout]);
            if (answered === "timeout" || answered === undefined) return "timeout";
            return answered.value;
        },
        cancel(intent) {
            const core = sessions.get(intent);
            if (!core) return "Refused";
            const outcome = core.cancel();
            if (outcome === "Requested") {
                void putCancel(core).then((answered) => {
                    if (!answered) catchUpLater();
                });
            }
            notify();
            return outcome;
        },
        confirmCancel(intent, accept) {
            const core = sessions.get(intent);
            if (!core) return "NoOffer";
            const confirmation = core.confirmCancel(accept, Date.now());
            const pending = core.pendingCancelCall();
            if (pending?.tag === "Settle") {
                void putSettle(core, pending.decision).then((heard) => {
                    if (!heard) catchUpLater();
                });
            }
            notify();
            return confirmation;
        },
        session(intent) {
            const core = sessions.get(intent);
            return core ? structuredClone(core.session) : undefined;
        },
        settled(intent, timeoutMs = 5_000) {
            return new Promise((resolve, reject) => {
                const check = () => {
                    const core = sessions.get(intent);
                    if (core && !core.servesProvider()) {
                        watchers.delete(check);
                        clearTimeout(timer);
                        resolve(structuredClone(core.session));
                    }
                };
                const timer = setTimeout(() => {
                    watchers.delete(check);
                    reject(new Error(`session ${intent} did not settle in ${timeoutMs} ms`));
                }, timeoutMs);
                watchers.add(check);
                check();
            });
        },
        crash,
        onCrash(fn) {
            crashHandlers.add(fn);
        },
        get log() {
            return log;
        },
        get funds() {
            return funds;
        },
    };
    return host;
}

/** Timing that keeps a test fast: every wait and retry in milliseconds. */
export const FAST_FUNDING_TIMING: Partial<FundingTiming> = {
    restartBaseMs: 1,
    restartMaxMs: 4,
    retryBaseMs: 1,
    retryMaxMs: 4,
    retryAttempts: 8,
    afterReleaseAttempts: 20,
    quoteDeadlineMs: 50,
    cancelWaitMs: 500,
};

/** What a session should reach, for {@link resumeAtEveryCheckpoint}. */
export interface ResumeExpectation {
    /** The stage the core ends the session in. */
    outcome: "Delivered" | "Released" | "Failed";
    /**
     * The steps the core stores, in order, by {@link updateName} (such as
     * `"Crediting"`), leaving out `Details`, `Deposit` and `PayoutRetrying`,
     * which a resumed worker may repeat.
     */
    updates?: string[];
}

/**
 * What the user does during a run of {@link resumeAtEveryCheckpoint}, such as
 * cancelling once the session reached a point and accepting the offer. It runs
 * alongside the worker in every run, crashes and restarts included.
 */
export type ResumeDriver = (host: FakeFundingHost, intent: string) => Promise<void>;

/**
 * Run a session through the provider's handlers once, then once more for
 * every call the worker makes to the host: each time crash the worker right
 * after the host took that call, start a fresh worker on the storage the
 * host kept, and check that
 * - the session still reaches `expect.outcome` (and `expect.updates`);
 * - the worker started the same top-ups and payment requests, under the
 *   same ids and amounts, as it did without a crash: a repeat after a
 *   restart is answered `AlreadyExists`, never started under a new id;
 * - no report was refused as `NotStarted`.
 *
 * Throws an `Error` naming the crash point that broke a rule; resolves with
 * the number of crash points it tried.
 */
export async function resumeAtEveryCheckpoint<S>(
    handlers: FundingProviderHandlers<S>,
    spec: SavedStateSpec<S>,
    session: { direction: FundingDirection; amount?: bigint; quote?: FundingQuote },
    expect: ResumeExpectation,
    options: FakeFundingHostOptions & {
        timing?: Partial<FundingTiming>;
        timeoutMs?: number;
        drive?: ResumeDriver;
    } = {},
): Promise<{ crashPoints: number }> {
    const run = async (crashAt: number | undefined) => {
        const host = createFakeFundingHost({
            ...options,
            crashAfter:
                crashAt === undefined ? undefined : (_call, _request, index) => index === crashAt,
        });
        const timing = { ...FAST_FUNDING_TIMING, ...options.timing };
        const workers: AbortController[] = [];
        const startWorker = () => {
            const controller = new AbortController();
            workers.push(controller);
            serveFunding(handlers, {
                client: host.connect(),
                state: spec,
                timing,
                signal: controller.signal,
            });
        };
        host.onCrash(() => {
            for (const worker of workers) worker.abort();
            queueMicrotask(startWorker);
        });
        startWorker();
        const intent = host.assign(session);
        const driving = options.drive?.(host, intent);
        try {
            const [settled] = await Promise.all([
                host.settled(intent, options.timeoutMs ?? 5_000),
                driving,
            ]);
            return { host, settled };
        } catch (error) {
            const label =
                crashAt === undefined ? "without a crash" : `crashing after call ${crashAt}`;
            const calls = host.log.map((entry) => `${entry.call}:${entry.answer}`).join(", ");
            throw new Error(`${label}: ${(error as Error).message}; calls: ${calls}`, {
                cause: error,
            });
        } finally {
            for (const worker of workers) worker.abort();
        }
    };

    const fundsOf = (host: FakeFundingHost) =>
        [...host.funds]
            .map(([id, { kind, amount }]) => `${kind}:${id}:${amount}`)
            .sort()
            .join("\n");
    const check = (
        label: string,
        host: FakeFundingHost,
        settled: FakeFundingSession,
        expectedFunds?: string,
    ) => {
        const fail = (message: string): never => {
            throw new Error(`${label}: ${message}`);
        };
        if (settled.stage.tag !== expect.outcome) {
            fail(`ended ${settled.stage.tag}, expected ${expect.outcome}`);
        }
        if (expect.updates) {
            const repeatable = new Set(["Details", "Deposit", "PayoutRetrying"]);
            const steps = settled.updates.map(updateName).filter((step) => !repeatable.has(step));
            if (steps.join() !== expect.updates.join()) {
                fail(`stored ${steps.join(", ")}, expected ${expect.updates.join(", ")}`);
            }
        }
        const started = fundsOf(host);
        if (expectedFunds !== undefined && started !== expectedFunds) {
            fail(`started funds\n${started}\nexpected\n${expectedFunds}`);
        }
        const refused = host.log.find((entry) => entry.answer === "NotStarted");
        if (refused)
            fail(`a report was refused NotStarted: ${JSON.stringify(refused.request, bigints)}`);
    };

    const reference = await run(undefined);
    check("without a crash", reference.host, reference.settled);
    const expectedFunds = fundsOf(reference.host);
    const crashPoints = reference.host.log.length;
    for (let point = 1; point <= crashPoints; point++) {
        const { host, settled } = await run(point);
        check(`crashing after call ${point}`, host, settled, expectedFunds);
    }
    return { crashPoints };
}

function bigints(_key: string, value: unknown): unknown {
    return typeof value === "bigint" ? value.toString() : value;
}
