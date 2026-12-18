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
