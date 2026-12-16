// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-cash-conversion`.
 *
 * Exported functions return a `Result`, so these arrive on the `err` channel rather than as
 * throws. Narrow with `isErrorOf(e, NoCashTransferError)` from `@parity/result`, or recognise
 * any SDK error with `isSdkError(e)` from `@parity/product-sdk-errors`.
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
