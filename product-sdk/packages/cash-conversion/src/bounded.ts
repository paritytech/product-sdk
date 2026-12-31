// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { CashConversionError, asError } from "./errors.js";

/**
 * `work`, or a `CashConversionError` once `ms` have passed without an answer. A transport that dies
 * without rejecting leaves a read pending for ever, and one such read would freeze the caller's
 * loop with nothing reported. The work itself is not cancelled: its answer, if one comes, is
 * dropped. A failure of the work is passed on as the error it is.
 */
export function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new CashConversionError(`${what} timed out after ${ms / 1000}s`)),
            ms,
        );
        work.then(resolve, (cause: unknown) => reject(asError(cause))).finally(() =>
            clearTimeout(timer),
        );
    });
}
