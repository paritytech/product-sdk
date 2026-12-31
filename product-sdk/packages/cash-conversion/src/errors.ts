// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-cash-conversion`.
 *
 * The functions that read a chain, a stack descriptor or a saved route return a `Result`, so
 * these arrive on the `err` channel rather than as throws. The pure helpers return plain values
 * and throw on input they cannot read. Narrow with `isErrorOf(e, NoCashTransferError)` from
 * `@parity/result`, or recognise any SDK error with `isSdkError(e)` from
 * `@parity/product-sdk-errors`.
 */
import type { SdkError } from "@parity/product-sdk-errors";
import { type Result, err, normalizeError, ok } from "@parity/result";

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
