// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The forms a caller saves a tick's state, a sizing, a quote and a run's state in, and the readers
 * that take them back. They hold bigints, which JSON refuses, and a run resumes from what was
 * saved: a reader takes a record only when every field is there and holds what was written in it.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import { CashConversionError, okValue } from "./errors.js";
import type { TickState } from "./pipeline.js";
import type { FundingQuote } from "./quote.js";
import { type SavedRoute, plain, recordedRoute, revived, shown } from "./route.js";
import type { FundingRunState } from "./run.js";
import type { FundingSizing } from "./sizing.js";

/** `Value` as JSON takes it: each bigint as `{ "$bigint": "<digits>" }`. */
type Saved<Value> = Value extends bigint
    ? { readonly $bigint: string }
    : Value extends object
      ? { readonly [Field in keyof Value]: Saved<Value[Field]> }
      : Value;

/**
 * A tick's state in the form `encodeTickState` writes, which `JSON.stringify` takes: the state's
 * own fields, with each bigint as `{ "$bigint": "<digits>" }`.
 */
export type SavedTickState = Saved<TickState>;

/**
 * A sizing in the form `encodeSizing` writes, which `JSON.stringify` takes: the sizing's own
 * fields, with each bigint as `{ "$bigint": "<digits>" }`.
 */
export type SavedSizing = Saved<FundingSizing>;

/**
 * A quote in the form `encodeQuote` writes, which `JSON.stringify` takes: its route and its sizing
 * in their own saved forms, and its target and slippage as `{ "$bigint": "<digits>" }`.
 */
export type SavedQuote = {
    readonly target: Saved<bigint>;
    readonly slippageBps: Saved<bigint>;
    readonly route: SavedRoute;
    readonly sizing: SavedSizing;
};

/**
 * A run's state in the form `encodeRunState` writes, which `JSON.stringify` takes: the state's
 * own fields, with each bigint of its tick state as `{ "$bigint": "<digits>" }`.
 */
export type SavedRunState = Saved<FundingRunState>;

/** What a saved field may hold: how a refusal names it, and whether a value is one. */
interface Kind<Value> {
    readonly named: string;
    readonly holds: (value: unknown) => value is Value;
}

const COUNT: Kind<number> = {
    named: "a whole number not below zero",
    holds: (value): value is number =>
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
};

const TIME: Kind<number> = {
    named: "a time in milliseconds",
    holds: (value): value is number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0,
};

const AMOUNT: Kind<bigint> = {
    named: "an amount not below zero",
    holds: (value): value is bigint => typeof value === "bigint" && value >= 0n,
};

const FLAG: Kind<boolean> = {
    named: "true or false",
    holds: (value): value is boolean => typeof value === "boolean",
};

const TEXT: Kind<string> = {
    named: "a string",
    holds: (value): value is string => typeof value === "string",
};

const FEES_IN: Kind<FundingSizing["feesIn"]> = {
    named: "'native' or 'asset'",
    holds: (value): value is FundingSizing["feesIn"] => value === "native" || value === "asset",
};

const orNull = <Value>(kind: Kind<Value>): Kind<Value | null> => ({
    named: `${kind.named} or null`,
    holds: (value): value is Value | null => value === null || kind.holds(value),
});

/**
 * The reader of one record's fields. Each read gives the field's value, an amount as the bigint
 * it stands for, or throws naming the record and the field.
 */
function fieldsOf(record: unknown, what: string) {
    if (typeof record !== "object" || record === null) {
        throw new CashConversionError(`a recorded ${what} must be an object`);
    }
    const fields = record as Record<string, unknown>;
    return <Value>(field: string, kind: Kind<Value>): Value => {
        const value = revived(fields[field]);
        if (!kind.holds(value)) {
            throw new CashConversionError(
                `${what} whose ${field} is not ${kind.named}: '${shown(fields[field])}'`,
            );
        }
        return value;
    };
}

/** What `read` returns, or the refusal it throws, on a `Result`. */
function reading<Value>(read: () => Value): Result<Value, CashConversionError> {
    try {
        return ok(read());
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/**
 * The tick's state as JSON takes it, for a caller that saves it as text: each bigint as
 * `{ "$bigint": "<digits>" }`. `recordedTickState` reads the result back.
 */
export function encodeTickState(state: TickState): SavedTickState {
    return plain(state) as SavedTickState;
}

/**
 * The state a saved record carries, for the tick a run resumes with. The record is a state as a
 * tick left it or as `encodeTickState` wrote it. Every field must be there and hold what a tick
 * writes in it: a count is a whole number not below zero, an amount a bigint not below zero, and
 * only the fields `freshTickState` leaves null may be null. A record short of that is refused
 * rather than filled in, since the state is what tells a resumed run of a submit whose answer is
 * still owed. Fields the state does not have are left out.
 */
export function recordedTickState(record: unknown): Result<TickState, CashConversionError> {
    return reading((): TickState => {
        const field = fieldsOf(record, "tick state");
        return {
            attempts: field("attempts", COUNT),
            psmRefusals: field("psmRefusals", COUNT),
            xcmSubmitted: field("xcmSubmitted", FLAG),
            peopleAtXcm: field("peopleAtXcm", AMOUNT),
            fundsSeenAt: field("fundsSeenAt", orNull(TIME)),
            nonceAtSubmit: field("nonceAtSubmit", orNull(COUNT)),
            inclusionBlock: field("inclusionBlock", orNull(COUNT)),
            inclusionHash: field("inclusionHash", orNull(TEXT)),
            arrived: field("arrived", FLAG),
            rejections: field("rejections", COUNT),
            lastRejection: field("lastRejection", orNull(TEXT)),
            sentToPeople: field("sentToPeople", orNull(AMOUNT)),
            peopleFeeCash: field("peopleFeeCash", orNull(AMOUNT)),
        };
    });
}

/**
 * A sizing as JSON takes it, for a caller that saves it as text: each bigint as
 * `{ "$bigint": "<digits>" }`. `recordedSizing` reads the result back.
 */
export function encodeSizing(sizing: FundingSizing): SavedSizing {
    return plain(sizing) as SavedSizing;
}

/**
 * The sizing a saved record carries, which holds the terms a tick converts on. The record is a
 * sizing as `sizeFunding` returned it or as `encodeSizing` wrote it. `feesIn` says which of the
 * two sizings it is, and every figure of that one must be there as a bigint not below zero;
 * anything else is refused rather than guessed. Fields that sizing does not have are left out.
 */
export function recordedSizing(record: unknown): Result<FundingSizing, CashConversionError> {
    return reading((): FundingSizing => {
        const field = fieldsOf(record, "sizing");
        const feesIn = field("feesIn", FEES_IN);
        const remoteFeeBuffer = field("remoteFeeBuffer", AMOUNT);
        const askedDeposit = field("askedDeposit", AMOUNT);
        if (feesIn === "native") {
            return {
                feesIn,
                remoteFeeBuffer,
                keepNativeForFees: field("keepNativeForFees", AMOUNT),
                askedDeposit,
            };
        }
        return {
            feesIn,
            remoteFeeBuffer,
            quotedDeposit: field("quotedDeposit", AMOUNT),
            askedDeposit,
            dispatchFee: field("dispatchFee", AMOUNT),
            heldBack: field("heldBack", AMOUNT),
        };
    });
}

/**
 * A quote as JSON takes it, for a caller that saves it as text: each bigint as
 * `{ "$bigint": "<digits>" }`, those of its route's location included. `recordedQuote` reads the
 * result back.
 */
export function encodeQuote(quote: FundingQuote): SavedQuote {
    return plain(quote) as SavedQuote;
}

/**
 * The quote a saved record carries, which a conversion then runs on. The record is a quote as
 * `quoteFunding` returned it or as `encodeQuote` wrote it. Its target and its slippage must be
 * there as bigints not below zero, its route must be one `recordedRoute` takes and its sizing one
 * `recordedSizing` takes; anything else is refused rather than guessed. Whether the sizing is the
 * route's is not judged here: a tick refuses terms that are not its route's before it reads
 * anything.
 */
export function recordedQuote(record: unknown): Result<FundingQuote, CashConversionError> {
    return reading((): FundingQuote => {
        const field = fieldsOf(record, "quote");
        const { route, sizing } = record as { route?: unknown; sizing?: unknown };
        return {
            target: field("target", AMOUNT),
            slippageBps: field("slippageBps", AMOUNT),
            route: okValue(recordedRoute(route)),
            sizing: okValue(recordedSizing(sizing)),
        };
    });
}

/**
 * A run's state as JSON takes it, for the `save` of a run that keeps it as text.
 * `recordedRunState` reads the result back.
 */
export function encodeRunState(state: FundingRunState): SavedRunState {
    return plain(state) as SavedRunState;
}

/**
 * The run state a saved record carries, which a run resumes from. The record is a state as a run
 * left it or as `encodeRunState` wrote it. Its tick state must be one `recordedTickState` takes,
 * its worked time a time not below zero, its last tick a time or null and its wait on the price
 * true or false; anything else is refused rather than guessed.
 */
export function recordedRunState(record: unknown): Result<FundingRunState, CashConversionError> {
    return reading((): FundingRunState => {
        const field = fieldsOf(record, "run state");
        const { tick } = record as { tick?: unknown };
        return {
            tick: okValue(recordedTickState(tick)),
            workedMs: field("workedMs", TIME),
            lastTickAt: field("lastTickAt", orNull(TIME)),
            waitingOnPrice: field("waitingOnPrice", FLAG),
        };
    });
}
