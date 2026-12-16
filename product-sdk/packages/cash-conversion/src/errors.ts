// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-cash-conversion`.
 *
 * A chain read that can fail returns a `Result`, so these arrive on the `err` channel rather than
 * as throws. The sizing and ordering helpers that read nothing throw a `CashConversionError` for an
 * argument no caller should pass. Narrow with `isErrorOf(e, NoCashTransferError)` from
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

/** The stack descriptor lacks what a conversion needs: a chain, the payment asset or Coinage. */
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
