// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The run: the loop that drives a conversion's ticks to their end. It ticks at the caller's pace,
 * saves the state before a submit leaves and after every tick, tells a failure a later tick mends
 * from one that ends the run, and ends a conversion that took more worked time than the caller
 * allows.
 *
 * WORKED TIME, NOT WALL CLOCK. Once funds are seen, the gap before each tick counts as worked,
 * cut to `maxTickGapMs`, so a process that slept does not fail its run on waking. A wait for the
 * deposit is not counted, and neither is a wait for a pool's price: both end when someone else
 * acts, and a caller with a deadline for them stops the run.
 *
 * A STOP IS NOT A FAILURE. `signal` ends the loop between two ticks, and a tick under way sends
 * nothing new. The state is saved, the run answers `stopped`, and a later run on that state goes
 * on from the chain.
 */
import { type Result, normalizeError } from "@parity/result";
import { bounded } from "./bounded.js";
import { type CashTransfer, type UnsafeApiSource, chooseCashTransfer } from "./cash-transfer.js";
import {
    CashConversionError,
    CashConversionInputError,
    FundingHeldError,
    FundingPriceError,
    FundingShortfallError,
    FundingTimeoutError,
    FundingTrappedError,
    NoCashTransferError,
    StackDescriptorError,
    attempt,
    okValue,
} from "./errors.js";
import {
    type FundingBalances,
    type FundingStep,
    type TickInput,
    type TickOutcome,
    type TickState,
    freshTickState,
    tickOnce,
} from "./pipeline.js";
import type { FundingQuote } from "./quote.js";
import {
    type ChainSpecSource,
    type ConversionNetwork,
    type PeopleNetworkReads,
    conversionNetwork,
} from "./stack.js";

/** A run's state. The caller saves it (`encodeRunState`) and resumes a run from the saved one. */
export interface FundingRunState {
    /** The ticks' own state. */
    tick: TickState;
    /** The time worked on the conversion since funds were seen, in milliseconds. */
    workedMs: number;
    /** When the last tick began, by the caller's `now`. Null before the first. */
    lastTickAt: number | null;
    /** The last tick left a deposit waiting for a pool's price, which is not worked time. */
    waitingOnPrice: boolean;
}

/** The state a run starts from. */
export const freshFundingRunState = (): FundingRunState => ({
    tick: freshTickState(),
    workedMs: 0,
    lastTickAt: null,
    waitingOnPrice: false,
});

/** What a run tells its caller as it goes. */
export type FundingRunStatus =
    /** A tick answered. */
    | { type: "tick"; outcome: TickOutcome }
    /** A tick or one of the first reads failed, and the next pass tries again. */
    | { type: "retry"; error: CashConversionError }
    /** `save` threw after a tick. The next pass saves again; a run that ends here ends unsaved. */
    | { type: "unsaved"; error: CashConversionError };

/** How a run ended, when no failure ended it. */
export type FundingRunOutcome =
    /** The target is on People and the conversion's block is final. */
    | { status: "settled"; balances: FundingBalances }
    /** `signal` stopped the run. A later run on its state goes on from the chain. */
    | { status: "stopped" };

/** What a run is given: what a tick takes, with the quote in place of the figures it decided. */
export interface FundingRunInput
    extends Omit<
        TickInput,
        | "chain"
        | "network"
        | "transfer"
        | "route"
        | "terms"
        | "target"
        | "slippageBps"
        | "maySubmit"
    > {
    /** The parts of a chain client a run reads. The client `getChainAPI()` returns has them. */
    chain: TickInput["chain"] & {
        individuality: PeopleNetworkReads;
        raw: { assetHub: ChainSpecSource & UnsafeApiSource; individuality: UnsafeApiSource };
    };
    /** What the conversion is held to, as `quoteFunding` decided it or `recordedQuote` read it. */
    quote: FundingQuote;
    /** The network, when the caller has it. Otherwise the run reads it before its first tick. */
    network?: ConversionNetwork;
    /** How CASH crosses to People, when the caller has it. Otherwise the run reads it. */
    transfer?: CashTransfer;
    /**
     * Keeps the state. Called before a submit leaves, ahead of `onBeforeSubmit`, and after every
     * tick, a failed one too. One that throws before a submit stops that submit.
     */
    save: (state: FundingRunState) => Promise<void> | void;
    /** The wait between two ticks, in milliseconds. */
    tickEveryMs: number;
    /** The most worked time the conversion may take once funds are seen, in milliseconds. */
    timeLimitMs: number;
    /** The most one gap between two ticks counts as worked, in milliseconds. */
    maxTickGapMs: number;
    /** Stops the run. A tick under way is finished and saved, and sends nothing new. */
    signal?: AbortSignal;
    onStatus?: (status: FundingRunStatus) => void;
}

/** One tick, as `tickOnce` runs it. */
type Tick = (
    input: TickInput,
    state: TickState,
) => Promise<Result<TickOutcome, CashConversionError>>;

/** Resolves after `ms`, or at once when `signal` aborts. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const wake = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", wake);
            resolve();
        };
        const timer = setTimeout(wake, ms);
        signal?.addEventListener("abort", wake);
    });
}

/**
 * The network and how CASH crosses to People: the caller's, or read from the chains, with a read
 * that failed tried again at the run's pace. Null when the run was stopped first. Throws when the
 * chains answer that they cannot convert, which no later read changes.
 */
async function runtimeFacts(
    input: FundingRunInput,
): Promise<{ network: ConversionNetwork; transfer: CashTransfer } | null> {
    const { chain, signal, tickTimeoutMs } = input;
    for (;;) {
        if (signal?.aborted) return null;
        const read = await attempt(async () => {
            const network =
                input.network ??
                okValue(await bounded(conversionNetwork(chain), tickTimeoutMs, "network read"));
            const transfer =
                input.transfer ??
                okValue(
                    await bounded(
                        chooseCashTransfer(chain, network),
                        tickTimeoutMs,
                        "transfer read",
                    ),
                );
            return { network, transfer };
        });
        if (read.ok) return read.value;
        if (
            read.error instanceof StackDescriptorError ||
            read.error instanceof NoCashTransferError
        ) {
            throw read.error;
        }
        input.onStatus?.({ type: "retry", error: read.error });
        await pause(input.tickEveryMs, signal);
    }
}

/**
 * Whether a tick's failure ends the run. A shortfall read while a submit is owed an answer stands
 * on a block the chain can still discard, so it ends the run only once that block is final.
 */
function endsRun(error: CashConversionError, state: TickState): boolean {
    if (error instanceof FundingShortfallError) return state.nonceAtSubmit === null;
    return (
        error instanceof FundingTrappedError ||
        error instanceof FundingHeldError ||
        error instanceof CashConversionInputError
    );
}

/** The loop of a run, with the tick it drives handed in. Throws the failure that ends the run. */
export async function driveTicks(
    input: FundingRunInput,
    state: FundingRunState,
    tick: Tick,
): Promise<FundingRunOutcome> {
    const { quote, signal } = input;
    for (const name of ["tickEveryMs", "timeLimitMs", "maxTickGapMs"] as const) {
        if (!Number.isFinite(input[name]) || input[name] <= 0) {
            throw new CashConversionInputError(
                `${name} of ${input[name]} is not a time above zero`,
            );
        }
    }
    const stopped = () => signal?.aborted === true;
    const onTheClock = () => state.tick.fundsSeenAt !== null && !state.waitingOnPrice;
    const saveAfterTick = async () => {
        try {
            await input.save(state);
        } catch (cause) {
            input.onStatus?.({
                type: "unsaved",
                error: normalizeError(cause, CashConversionError),
            });
        }
    };

    const facts = await runtimeFacts(input);
    if (facts === null) return { status: "stopped" };

    for (;;) {
        if (stopped()) return { status: "stopped" };

        const startedAt = input.now();
        if (state.lastTickAt !== null && onTheClock()) {
            const gap = Math.max(startedAt - state.lastTickAt, 0);
            state.workedMs += Math.min(gap, input.maxTickGapMs);
        }
        state.lastTickAt = startedAt;

        let refused = false;
        const answer = await tick(
            {
                ...input,
                ...facts,
                route: quote.route,
                terms: quote.sizing,
                target: quote.target,
                slippageBps: quote.slippageBps,
                maySubmit: () => {
                    refused = stopped();
                    return !refused;
                },
                onBeforeSubmit: async () => {
                    await input.save(state);
                    await input.onBeforeSubmit?.();
                },
            },
            state.tick,
        );

        let stoodAt: FundingStep | null = null;
        if (answer.ok) {
            const { step, balances, settled } = answer.value;
            // A deposit the gate holds short waits on the pool's price, as one the price error
            // names does.
            state.waitingOnPrice =
                quote.route.tier === "pool" && step === "await-deposit" && balances.deposit > 0n;
            await saveAfterTick();
            input.onStatus?.({ type: "tick", outcome: answer.value });
            if (settled) return { status: "settled", balances };
            stoodAt = step;
        } else if (refused) {
            await saveAfterTick();
            return { status: "stopped" };
        } else {
            const { error } = answer;
            if (error instanceof FundingPriceError) state.waitingOnPrice = true;
            else if (state.tick.fundsSeenAt !== null) state.waitingOnPrice = false;
            await saveAfterTick();
            if (endsRun(error, state.tick)) throw error;
            input.onStatus?.({ type: "retry", error });
        }

        if (onTheClock() && state.workedMs > input.timeLimitMs) {
            throw new FundingTimeoutError(
                state.workedMs,
                input.timeLimitMs,
                stoodAt,
                answer.ok ? undefined : { cause: answer.error },
            );
        }
        await pause(input.tickEveryMs, signal);
    }
}

/**
 * Converts the deposit of a quote into its target of CASH on People: ticks every `tickEveryMs`
 * until a tick is settled, saving `state` as it goes. A run resumed from a saved state goes on
 * from the chain and keeps its worked time.
 *
 * A tick's failure is reported through `onStatus` and tried again, except those that end a run:
 * `FundingTrappedError`, `FundingHeldError`, a `CashConversionInputError`, and a
 * `FundingShortfallError` once the conversion's block is final. A `FundingPriceError` is waited
 * out, and that wait is not worked time. Fails with `FundingTimeoutError` when the conversion has
 * taken more than `timeLimitMs` of worked time since funds were seen, and with a
 * `CashConversionInputError`, before anything is read, when one of the three times is not above
 * zero. With no `network` or `transfer`, it reads them first and tries a read that failed again,
 * and fails with `StackDescriptorError` or `NoCashTransferError` when the chains answer that they
 * cannot convert.
 */
export function runFunding(
    input: FundingRunInput,
    state: FundingRunState,
): Promise<Result<FundingRunOutcome, CashConversionError>> {
    return attempt(() => driveTicks(input, state, tickOnce));
}
