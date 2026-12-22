// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-cash-conversion`.
 *
 * The functions that read a chain, a stack descriptor or a saved record return a `Result`, so
 * these arrive on the `err` channel rather than as throws. The pure helpers return plain values
 * and throw on input they cannot read. Narrow with `isErrorOf(e, NoCashTransferError)` from
 * `@parity/result`, or recognise any SDK error with `isSdkError(e)` from
 * `@parity/product-sdk-errors`.
 */
import type { SdkError } from "@parity/product-sdk-errors";
import { type Result, err, normalizeError, ok } from "@parity/result";
import type { HexString } from "polkadot-api";

/**
 * Base class for errors raised by `@parity/product-sdk-cash-conversion`. Carries any failure the more
 * specific classes below do not name, such as a chain read that did not answer, as its `cause`.
 */
export class CashConversionError extends Error implements SdkError {
    readonly isSdkError = true as const;
    readonly source = "cash-conversion";

    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "CashConversionError";
    }
}

/**
 * The stack is not one a conversion can run on: a chain, the payment asset or Coinage is missing,
 * or a chain or the payment asset is there twice. Raised as well when no known stack has the
 * connected Asset Hub, and when a descriptor is of another Asset Hub than the connected one.
 */
export class StackDescriptorError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "StackDescriptorError";
    }
}

/** Neither chain trusts a teleport of CASH, and People does not take Asset Hub as its reserve. */
export class NoCashTransferError extends CashConversionError {
    constructor(options?: ErrorOptions) {
        super("this network does not let CASH move between Asset Hub and People", options);
        this.name = "NoCashTransferError";
    }
}

/**
 * Asset Hub gives no price for the amount: the pair has no pool, or its pool holds too little for
 * it. The chain answered, so this is not a read that failed.
 */
export class NoPoolPriceError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "NoPoolPriceError";
    }
}

/**
 * The deposit does not cover what a program keeps out of the conversion for its own fees. A
 * caller pricing a deposit already on the account reads it as nothing to convert.
 */
export class DepositBelowFeesError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "DepositBelowFeesError";
    }
}

/**
 * The target is too small to size a deposit for: the fees are measured with a program that
 * carries what the target needs, and that is under what the program keeps out for its own fees.
 * The least target a route sizes follows those fees as they are read. The estimator's
 * `DepositBelowFeesError` is its `cause`.
 */
export class TargetBelowFeesError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "TargetBelowFeesError";
    }
}

/**
 * Asset Hub's dry run rejected the call. Carries the dispatch error so a caller can act on its
 * kind, as the pipeline does for the PSM's refusals of a mint.
 */
export class ProgramRejectedError extends CashConversionError {
    constructor(
        readonly dispatchError: unknown,
        reason: string,
        options?: ErrorOptions,
    ) {
        super(`not submitted: Asset Hub rejects the program: ${reason}`, options);
        this.name = "ProgramRejectedError";
    }
}

/**
 * The caller gave something no chain read could mend: an amount or a count out of range, terms
 * that are not the route's, or a signer whose public key is not an account id. Calling again with
 * the same input fails the same way.
 */
export class CashConversionInputError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "CashConversionInputError";
    }
}

/**
 * Ends a run: the transfer arrived on People and left the account short of the target, because
 * People's fee took more than the buffer sent along for it.
 */
export class FundingShortfallError extends CashConversionError {
    constructor(
        readonly arrived: bigint,
        readonly needed: bigint,
        options?: ErrorOptions,
    ) {
        super(
            `funding shortfall: ${arrived} of ${needed} CASH arrived on People, since its fee took more than the buffer sent along for it`,
            options,
        );
        this.name = "FundingShortfallError";
    }
}

/**
 * Ends the conversion: the program left the CASH in People's trap, keyed to the account, and a
 * claim signed by the account takes it back. The run turns into that recovery.
 */
export class FundingTrappedError extends CashConversionError {
    constructor(
        /** The CASH the trap holds, which the claim must name exactly. */
        readonly amount: bigint,
        /** The key People counts the trap under. */
        readonly key: HexString,
        /** The account's public key, the claimer the program named. */
        readonly claimerHex: string,
        options?: ErrorOptions,
    ) {
        super(`funding trapped: ${amount} CASH is in People's trap ${key}`, options);
        this.name = "FundingTrappedError";
    }
}

/**
 * Ends a run with the deposit still on the account: the chain would not take the conversion, and
 * it is not sent through another tier instead. `unavailable`: the PSM refused the mint as many
 * times over the run as the caller allows, paused or over its ceiling, and a later run may find
 * it open. `will-not-serve`: the PSM refused the swap as quoted, which the same route and amount
 * would meet again. `rejected`: the program was rejected at inclusion with the same answer as
 * many times in a row as the caller allows, each costing its dispatch fee.
 */
export class FundingHeldError extends CashConversionError {
    constructor(
        readonly reason: string,
        readonly kind: "unavailable" | "will-not-serve" | "rejected",
        options?: ErrorOptions,
    ) {
        super(`funding held (${kind}): ${reason}`, options);
        this.name = "FundingHeldError";
    }
}

/**
 * Does not end a run: the deposit passed the gate, but the pool's quote for what the fees leave
 * of it is under the target. Nothing was submitted, and a later tick converts once the price
 * covers the target.
 */
export class FundingPriceError extends CashConversionError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "FundingPriceError";
    }
}

/**
 * Ends a run: the conversion did not settle within the worked time its caller allows once funds
 * were seen. A submit may still be owed an answer, which the run's state says and a later run on
 * that state settles from the chain. `step` is where the last tick stood, or null when that tick
 * failed, and its failure is then the `cause`.
 */
export class FundingTimeoutError extends CashConversionError {
    constructor(
        /** The time counted as worked, in milliseconds. */
        readonly workedMs: number,
        /** The time the caller allows, in milliseconds. */
        readonly limitMs: number,
        readonly step: "await-deposit" | "convert" | "await-arrival" | "done" | null,
        options?: ErrorOptions,
    ) {
        super(
            `funding timed out: ${workedMs} ms worked of the ${limitMs} allowed, ${step === null ? "and the last tick failed" : `at ${step}`}`,
            options,
        );
        this.name = "FundingTimeoutError";
    }
}

/**
 * `cause` as an error: itself when it is one, so a caller can still tell its class, and a
 * `CashConversionError` carrying it when a rejection gave something else.
 */
export const asError = (cause: unknown): Error =>
    cause instanceof Error ? cause : new CashConversionError(String(cause), { cause });

/**
 * The value of a `Result`, or its error thrown as it is, so its class survives. For use inside
 * `attempt`, which puts the throw back on a `Result`.
 */
export function okValue<T>(result: Result<T, CashConversionError>): T {
    if (!result.ok) throw result.error;
    return result.value;
}

/**
 * Runs `work` and puts what it returns or throws on a `Result`. A thrown `CashConversionError` passes
 * through unchanged, so callers can still narrow it; anything else becomes one with the original
 * as its cause.
 */
export async function attempt<T>(work: () => Promise<T>): Promise<Result<T, CashConversionError>> {
    try {
        return ok(await work());
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}
