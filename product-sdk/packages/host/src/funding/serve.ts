// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The serve loop of a funding provider's worker: it answers the calls the
 * core makes to the worker (quote asks, session assignments, cancels and the
 * user's answers to cancel offers), runs each session through the provider's
 * handlers, and turns how a session ends into its final report.
 *
 * @module
 */
import type {
    FundingAssignment,
    FundingCancelAnswer,
    FundingCancelDecision,
    FundingFailure,
    FundingQuoteAnswer,
    FundingQuoteAsk,
} from "@parity/truapi";
import { type Logger, createLogger } from "@parity/product-sdk-logger";
import { err, ok } from "neverthrow";

import { HostUnavailableError } from "../errors.js";
import { getClientSync } from "../transport.js";
import { type FundingClient, call } from "./client.js";
import { FundingAbortedError, FundingFailed, SessionOverError } from "./errors.js";
import { quoteProblem, refuse } from "./quotes.js";
import {
    type CancelOffer,
    DEFAULT_FUNDING_TIMING,
    FundingSession,
    type FundingTiming,
    sessionControls,
} from "./session.js";
import { type SavedStateSpec, sessionStateKey } from "./state.js";
import { sleep } from "./time.js";

/** What a provider's worker does with the calls the core makes to it. */
export interface FundingProviderHandlers<S> {
    /**
     * Price an ask. A throw, or no answer within `quoteDeadlineMs`, answers
     * `Refused { Unavailable }`, and so does a quote the core could not show
     * (see {@link quoteProblem}). Use `validateAsk` and `refuse` for refusals.
     */
    onQuote(
        ask: FundingQuoteAsk,
        context: QuoteContext,
    ): FundingQuoteAnswer | Promise<FundingQuoteAnswer>;
    /**
     * Run one session to its end. Called again for the same intent after a
     * restart, with `session.state` as last checkpointed. Resolve when the
     * provider has no more work on it: for a withdrawal, after the payout and
     * any refund. Call `session.fail(reason)` to end it as `Failed`; any other
     * throw runs it again later, after a doubling wait.
     */
    onAssigned(session: FundingSession<S>): Promise<void>;
    /**
     * The user asked to cancel, in any phase. Answer in full: `{ stop: true }`
     * stops the session, which only works while `session.cancellable` (money
     * has not moved); `{ offer }` offers terms the host shows the user;
     * `{ refuse }` refuses with the provider's own words. Stopping aborts
     * `session.signal` and answers `Stopped`, and the core ends the session
     * as `Failed { Cancelled }`.
     *
     * A boolean is shorthand while `session.cancellable`: `true` stops,
     * `false` refuses (a second cancel from the user ends the session
     * anyway). Once money moved a boolean, or no `onCancel`, leaves the
     * answer to `onCancelRequest`. Without `onCancel` a cancellable session
     * stops.
     */
    onCancel?(session: FundingSession<S>): boolean | CancelAnswer | Promise<boolean | CancelAnswer>;
    /**
     * The user asked to cancel after money moved, and `onCancel` left the
     * answer to this. Answer with an offer, which the host shows the user, or
     * a refusal. The default refuses. A saved offer is made again as it was
     * when the core asks again after a restart, whatever its `expiresAt`: the
     * core decides that it lapsed. While an offer is open, call
     * `session.untilCancelDecided()` before the step it would undo.
     */
    onCancelRequest?(
        session: FundingSession<S>,
    ):
        | { offer: CancelOffer }
        | { refuse: string }
        | Promise<{ offer: CancelOffer } | { refuse: string }>;
    /**
     * The user accepted the offer. `onAssigned` is stopped first (its signal
     * aborts), and this runs on a fresh signal; resolve once the cancel is
     * settled. Refund a withdrawal with `session.refund`, exactly the
     * accepted `refund`, and end a top-up with `session.fail("Refunded")`
     * once the user's payment is on its way back. The default does the
     * latter for a top-up; a provider that offers to cancel a withdrawal must
     * handle it.
     */
    onCancelAccepted?(session: FundingSession<S>): Promise<void>;
    /** The user declined the offer, or it lapsed. `onAssigned` carries on. */
    onCancelDeclined?(session: FundingSession<S>): void;
}

/**
 * A provider's answer to a cancel: stop the session (only before money
 * moved), offer terms, or refuse with the provider's reason.
 */
export type CancelAnswer = { stop: true } | { offer: CancelOffer } | { refuse: string };

/** What a cancel after money moved is answered with when the provider has no `onCancelRequest`. */
const DEFAULT_REFUSAL = "This payment can no longer be cancelled";
/** What a cancel before money moved is answered with when `onCancel` keeps the session. */
const NOT_STOPPED = "This payment cannot be stopped right now";
/** What a cancel of a session the provider already finished is answered with. */
const ALREADY_COMPLETE = "This payment is already complete";

/** Context for answering one ask. */
export interface QuoteContext {
    /** Aborted at the quote deadline, or when the core stops waiting. */
    signal: AbortSignal;
}

/** Options for {@link serveFunding}. */
export interface ServeFundingOptions<S> {
    /** How the provider's saved state is versioned, created and migrated. */
    state: SavedStateSpec<S>;
    /** Stops serving: drops the handlers and aborts every session without reporting anything. */
    signal?: AbortSignal;
    /** Waits and retries; see {@link FundingTiming} for the defaults. */
    timing?: Partial<FundingTiming>;
    /**
     * Times in a row a session that stops on an error runs again before the
     * provider gives up on it. Giving up ends a session no money moved for as
     * `Failed { Other { code: "provider_stuck" } }`; one money moved for keeps
     * running again, so the user's money is never stranded. Default 6.
     */
    maxRestarts?: number;
    logger?: Logger;
    /** The host client; the cached TruAPI client by default. A test passes a fake. */
    client?: FundingClient;
}

/** A running serve loop. */
export interface FundingServer {
    /** Resolves once `signal` stops the loop. */
    readonly done: Promise<void>;
    /** Intents of the sessions running now. */
    readonly running: ReadonlySet<string>;
}

interface Running<S> {
    session: FundingSession<S>;
    controller: AbortController;
    cancelRequested: boolean;
    cancelAccepted: boolean;
    /** `onCancelAccepted` is running, so an abort is the server stopping, not the acceptance. */
    settlingCancel: boolean;
}

/** A session the core handed to this worker. */
interface Held<S> {
    /** The assignment, with the last step the session reached when it last stopped. */
    assignment: FundingAssignment;
    /** The session once its state is loaded, while it runs. */
    ready?: Promise<Running<S>>;
    /** A run after a session stopped on an error. */
    restartTimer?: ReturnType<typeof setTimeout>;
}

/** How many finished sessions the worker remembers, to answer a late cancel for one. */
const FINISHED_KEPT = 1_000;

/** An error answer: the worker did not answer, so the core asks again later. */
const unanswered = (reason: string) =>
    err({ tag: "Domain" as const, value: { tag: "V1" as const, value: { reason } } });

const refused = (reason: string): FundingCancelAnswer => ({ tag: "Refused", value: { reason } });

/** Restarts in a row before a session no money moved for is given up. */
const DEFAULT_MAX_RESTARTS = 6;

/** How a session the provider gave up on ends. */
export const PROVIDER_STUCK: FundingFailure = {
    tag: "Other",
    value: { code: "provider_stuck", message: "The provider could not complete this payment" },
};

/**
 * Serve the funding sessions the core assigns to this provider.
 *
 * The core calls the worker: to price an ask, to hand it a session, to cancel
 * one, and to pass on the user's answer to a cancel offer. Once the worker
 * connects, the core hands it every session it still serves, then repeats
 * any cancel or cancel decision it never heard answered, so a worker that
 * restarts carries on where it stopped, from the state each session kept in
 * the worker's host storage. A session that stops on an error runs again
 * after a doubling wait.
 *
 * @throws HostUnavailableError outside a host container, when no `client` is given.
 *
 * @example
 * ```ts
 * import { serveFunding, validateAsk, quoted } from "@parity/product-sdk-host/funding-provider";
 *
 * serveFunding<CardState>(
 *     {
 *         onQuote: (ask) => {
 *             const served = validateAsk(ask, POLICY);
 *             return served.ok ? quoted(price(ask)) : served.error;
 *         },
 *         async onAssigned(session) {
 *             // drive the session; see the funding skill for a whole flow
 *         },
 *     },
 *     { state: { version: 1, initial: () => ({ phase: "new" }) } },
 * );
 * ```
 */
export function serveFunding<S>(
    handlers: FundingProviderHandlers<S>,
    options: ServeFundingOptions<S>,
): FundingServer {
    const client = options.client ?? (getClientSync() as FundingClient | null);
    if (!client) throw new HostUnavailableError("serveFunding: TruAPI unavailable");
    const timing: FundingTiming = { ...DEFAULT_FUNDING_TIMING, ...options.timing };
    const maxRestarts = options.maxRestarts ?? DEFAULT_MAX_RESTARTS;
    const log = options.logger ?? createLogger("funding-provider");
    const held = new Map<string, Held<S>>();
    const running = new Map<string, Running<S>>();
    const restarts = new Map<string, number>();
    /** Sessions the provider finished, oldest first, so a late cancel is answered without running them again. */
    const finished = new Set<string>();
    let stopped = false;
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
    });

    /** Load the session's state and run it, unless it runs already. */
    const start = (intent: string) => {
        const entry = held.get(intent);
        if (stopped || !entry || entry.ready || finished.has(intent)) return;
        if (entry.restartTimer !== undefined) clearTimeout(entry.restartTimer);
        entry.restartTimer = undefined;
        const ready = (async (): Promise<Running<S>> => {
            const { value: saved } = await call(
                client.localStorage.read({ key: sessionStateKey(intent) }),
                "localStorage.read",
            );
            const controller = new AbortController();
            const session = new FundingSession<S>({
                client,
                assignment: entry.assignment,
                saved,
                spec: options.state,
                timing,
                logger: log,
                signal: controller.signal,
            });
            return {
                session,
                controller,
                cancelRequested: false,
                cancelAccepted: session.cancel?.state === "accepted",
                settlingCancel: false,
            };
        })();
        entry.ready = ready;
        ready.then(
            (run) => {
                if (stopped) return;
                running.set(intent, run);
                void (run.cancelAccepted ? settleCancel(run) : runSession(run));
            },
            (error: unknown) => {
                entry.ready = undefined;
                restartLater(intent, error);
            },
        );
    };

    const runSession = async (run: Running<S>) => {
        try {
            await handlers.onAssigned(run.session);
            // `onAssigned` swallowed the abort of a cancel: settle what the
            // user accepted, or leave a stopped session as `settle` does.
            if (run.cancelAccepted && !run.settlingCancel) return await settleCancel(run);
            if (run.cancelRequested && run.controller.signal.aborted) {
                return await release(run);
            }
            await end(run);
        } catch (error) {
            await settle(run, error);
        }
    };

    /** Settle a cancel the user accepted, on a fresh signal. */
    const settleCancel = async (run: Running<S>) => {
        const { session } = run;
        run.settlingCancel = true;
        run.controller = new AbortController();
        sessionControls(session).rebind(run.controller.signal);
        try {
            if (handlers.onCancelAccepted) await handlers.onCancelAccepted(session);
            else if (session.direction === "In") session.fail("Refunded");
            else
                throw new TypeError(
                    "onCancelAccepted must refund a withdrawal it offered to cancel",
                );
            await end(run);
        } catch (error) {
            await settle(run, error);
        }
    };

    /** The session stopped running here. The core may hand it back. */
    const release = async (run: Running<S>) => {
        const { intent } = run.session;
        running.delete(intent);
        restarts.delete(intent);
        const entry = held.get(intent);
        if (entry) entry.ready = undefined;
        await sessionControls(run.session).runEndHooks();
    };

    /**
     * The provider is done with the session: forget it but for its intent,
     * so a late cancel is answered, and drop its state, unless the core
     * still needs it.
     */
    const end = async (run: Running<S>, keepState = false) => {
        const { intent } = run.session;
        await release(run);
        held.delete(intent);
        finished.add(intent);
        if (finished.size > FINISHED_KEPT) {
            const oldest = finished.values().next().value;
            if (oldest !== undefined) finished.delete(oldest);
        }
        if (keepState) return;
        await sessionControls(run.session)
            .forgetState()
            .catch((error: unknown) =>
                log.warn("dropping an ended session's state failed", {
                    intent: run.session.intent,
                    error,
                }),
            );
    };

    /** The core no longer serves the session, and never hands it back. */
    const over = (run: Running<S>) => end(run);

    const settle = async (run: Running<S>, error: unknown) => {
        const { session } = run;
        if (stopped) {
            running.delete(session.intent);
            return;
        }
        const aborted = error instanceof FundingAbortedError || run.controller.signal.aborted;
        try {
            if (error instanceof SessionOverError) return await over(run);
            if (
                run.cancelAccepted &&
                !run.settlingCancel &&
                !(error instanceof FundingFailed) &&
                aborted
            ) {
                return void (await settleCancel(run));
            }
            if (error instanceof FundingFailed) {
                const outcome = await sessionControls(session).reportFailure(error.reason);
                // Funds are moving, so the core keeps the session and may hand
                // it back: its state stays.
                if (outcome === "funds-moving") {
                    log.info("funds are moving; the core settles the session", {
                        intent: session.intent,
                    });
                    return await end(run, true);
                }
                return await end(run);
            }
            // The worker answered `Stopped`, so the core ended the session as
            // cancelled. Its state stays, in case the core hands it back.
            if (run.cancelRequested && aborted) return await release(run);
        } catch (reportError) {
            if (reportError instanceof SessionOverError) return await over(run);
            return restart(run, reportError);
        }
        restart(run, error);
    };

    /**
     * A session that stopped on an error runs again after a doubling wait,
     * unless it stopped `maxRestarts` times in a row and no money moved for
     * it: then the provider gives up on it.
     */
    const restart = (run: Running<S>, error: unknown) => {
        const attempt = (restarts.get(run.session.intent) ?? 0) + 1;
        if (attempt > maxRestarts && run.session.cancellable) return void giveUp(run, error);
        runAgain(run, error);
    };

    /** End a session that keeps failing as `provider_stuck`. */
    const giveUp = async (run: Running<S>, error: unknown) => {
        const { session } = run;
        log.error("session keeps failing; giving up on it", { intent: session.intent, error });
        try {
            const outcome = await sessionControls(session).reportFailure(PROVIDER_STUCK);
            // The core saw funds start after all, so the session must go on.
            if (outcome === "funds-moving") return runAgain(run, error);
        } catch (reportError) {
            if (!(reportError instanceof SessionOverError)) return runAgain(run, reportError);
        }
        await end(run);
    };

    const runAgain = (run: Running<S>, error: unknown) => {
        const { session } = run;
        running.delete(session.intent);
        const entry = held.get(session.intent);
        if (!entry) return;
        entry.ready = undefined;
        entry.assignment = { ...entry.assignment, lastUpdate: sessionControls(session).lastStep() };
        restartLater(session.intent, error);
    };

    const restartLater = (intent: string, error: unknown) => {
        const entry = held.get(intent);
        if (stopped || !entry) return;
        log.warn("session stopped; it runs again", { intent, error });
        const attempt = (restarts.get(intent) ?? 0) + 1;
        restarts.set(intent, attempt);
        const wait = Math.min(timing.restartBaseMs * 2 ** (attempt - 1), timing.restartMaxMs);
        entry.restartTimer = setTimeout(() => {
            entry.restartTimer = undefined;
            start(intent);
        }, wait);
    };

    /**
     * The running session `intent` names, started now when it is held but
     * not running, as a cancel may come for one that stopped on an error.
     * Waits a while for the assignment, which the core may hand over after
     * the call. `"finished"` for a session the provider finished, which does
     * not run again; `undefined` when it does not run in time.
     */
    const runningOf = async (intent: string): Promise<Running<S> | "finished" | undefined> => {
        const deadline = Date.now() + timing.cancelWaitMs;
        for (;;) {
            if (stopped) return undefined;
            if (finished.has(intent)) return "finished";
            const entry = held.get(intent);
            if (entry) {
                start(intent);
                const ready = entry.ready;
                if (ready) {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const timeout = new Promise<undefined>((resolve) => {
                        timer = setTimeout(
                            () => resolve(undefined),
                            Math.max(0, deadline - Date.now()),
                        );
                    });
                    try {
                        const run = await Promise.race([ready, timeout]);
                        if (run) return run;
                    } catch {
                        // Loading failed; it runs again later.
                    } finally {
                        clearTimeout(timer);
                    }
                    return undefined;
                }
            }
            if (Date.now() >= deadline) return undefined;
            await sleep(Math.min(timing.retryBaseMs, 50));
        }
    };

    /**
     * Answer a cancel: a saved offer again, as the core decides when it
     * lapsed; else what `onCancel` answers in full; else stop while money has
     * not moved, or what `onCancelRequest` says once it has.
     */
    const answerCancel = async (run: Running<S>): Promise<FundingCancelAnswer> => {
        const { session } = run;
        if (run.cancelAccepted) return refused(DEFAULT_REFUSAL);
        const open = session.cancel;
        if (open?.state === "offered") return sessionControls(session).recordOffer(open);
        let reply = handlers.onCancel ? await handlers.onCancel(session) : undefined;
        if (typeof reply === "boolean") {
            reply = !session.cancellable
                ? undefined
                : reply
                  ? { stop: true }
                  : { refuse: NOT_STOPPED };
        }
        if (reply === undefined) {
            if (session.cancellable) reply = { stop: true };
            else if (handlers.onCancelRequest) reply = await handlers.onCancelRequest(session);
            else reply = { refuse: DEFAULT_REFUSAL };
        }
        if ("stop" in reply) {
            if (!session.cancellable) {
                log.error("money moved, so the session cannot stop; refusing", {
                    intent: session.intent,
                });
                return refused(DEFAULT_REFUSAL);
            }
            run.cancelRequested = true;
            run.controller.abort();
            return { tag: "Stopped" };
        }
        if ("refuse" in reply) return refused(reply.refuse);
        if (session.direction === "Out" && !handlers.onCancelAccepted) {
            log.error("a withdrawal's cancel offer needs onCancelAccepted; refusing", {
                intent: session.intent,
            });
            return refused(DEFAULT_REFUSAL);
        }
        return sessionControls(session).recordOffer(reply.offer);
    };

    /** Hear the user's answer to the offer, once it is saved. */
    const hearDecision = async (run: Running<S>, decision: FundingCancelDecision) => {
        if (decision.tag === "Accepted") {
            if (run.cancelAccepted) return;
            await sessionControls(run.session).markCancelAccepted(decision.value);
            // The core may pass the decision on again while the first is
            // saving: only the first stops the session.
            if (run.cancelAccepted) return;
            run.cancelAccepted = true;
            run.controller.abort();
            return;
        }
        if (await sessionControls(run.session).markCancelDeclined())
            handlers.onCancelDeclined?.(run.session);
    };

    const quote = async (ask: FundingQuoteAsk, signal: AbortSignal) => {
        const controller = new AbortController();
        const stop = () => controller.abort();
        signal.addEventListener("abort", stop, { once: true });
        const deadline = setTimeout(stop, timing.quoteDeadlineMs);
        let reply: FundingQuoteAnswer;
        try {
            reply = await Promise.race([
                Promise.resolve(handlers.onQuote(ask, { signal: controller.signal })),
                new Promise<FundingQuoteAnswer>((resolve) =>
                    controller.signal.addEventListener(
                        "abort",
                        () => resolve(refuse.unavailable()),
                        { once: true },
                    ),
                ),
            ]);
        } catch (error) {
            log.warn("onQuote failed", { error });
            reply = refuse.unavailable();
        } finally {
            clearTimeout(deadline);
            signal.removeEventListener("abort", stop);
        }
        if (reply.tag === "Quoted") {
            const problem = quoteProblem(ask, reply.value.quote);
            if (problem) {
                log.error("the core cannot show this quote; refusing the ask", { problem });
                return refuse.unavailable();
            }
        }
        return reply;
    };

    const registrations = [
        client.fundingProvider.onQuote(async ({ ask }, { signal }) => ok(await quote(ask, signal))),
        client.fundingProvider.onAssign(({ session: assignment }) => {
            if (stopped) return unanswered("the worker is stopping");
            // A session the provider finished does not run again.
            if (finished.has(assignment.intent)) return ok(undefined);
            const entry = held.get(assignment.intent);
            if (!entry) {
                held.set(assignment.intent, { assignment });
                start(assignment.intent);
            } else if (!entry.ready && entry.restartTimer === undefined) {
                start(assignment.intent);
            }
            return ok(undefined);
        }),
        client.fundingProvider.onCancel(async ({ intent }) => {
            const run = await runningOf(intent);
            if (run === "finished") return ok(refused(ALREADY_COMPLETE));
            if (!run) return unanswered(`session ${intent} is not running here`);
            try {
                return ok(await answerCancel(run));
            } catch (error) {
                log.warn("answering a cancel failed", { intent, error });
                return unanswered("answering the cancel failed");
            }
        }),
        client.fundingProvider.onSettleCancel(async ({ intent, decision }) => {
            const run = await runningOf(intent);
            // Nothing is left to settle for a session the provider finished.
            if (run === "finished") return ok(undefined);
            if (!run) return unanswered(`session ${intent} is not running here`);
            try {
                await hearDecision(run, decision);
                return ok(undefined);
            } catch (error) {
                // The core passes the decision on again if it was not heard.
                log.warn("saving the cancel decision failed", { intent, error });
                return unanswered("saving the decision failed");
            }
        }),
    ];

    const stopServing = () => {
        if (stopped) return;
        stopped = true;
        for (const registration of registrations) registration.unsubscribe();
        for (const entry of held.values()) {
            if (entry.restartTimer !== undefined) clearTimeout(entry.restartTimer);
        }
        for (const run of running.values()) run.controller.abort();
        running.clear();
        resolveDone();
    };
    if (options.signal?.aborted) stopServing();
    else options.signal?.addEventListener("abort", stopServing, { once: true });

    return {
        done,
        get running() {
            return new Set(running.keys());
        },
    };
}
