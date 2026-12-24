// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0

/** Base error for the merchant payment API. */
export class ProductMerchantError extends Error {
    override readonly name: string = "ProductMerchantError";
}

/** Thrown when the caller supplies invalid payment input or configuration. */
export class PaymentInputError extends ProductMerchantError {
    override readonly name = "PaymentInputError";
}

/** Thrown when a payment candidate declares more coins than the merchant accepts. */
export class PaymentCoinLimitError extends ProductMerchantError {
    override readonly name = "PaymentCoinLimitError";

    constructor(
        readonly count: number,
        readonly maxCoins: number,
    ) {
        super(`more than ${maxCoins} coins (${count})`);
    }
}
