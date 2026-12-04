// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test helpers for `@parity/product-sdk-merchant`.
 *
 * `encryptPayment` builds the statement data the Polkadot App would publish, so
 * a test can pay a link without a phone. `vectorsV1` is the shared test-vector
 * file every implementation of the payment format runs (merchant or payer, any
 * language); the same JSON is `src/vectors/v1.json` in the repository.
 *
 * @packageDocumentation
 */
export { encryptPayment, type EncryptPaymentParams } from "./encryption.js";
export { default as vectorsV1 } from "./vectors/v1.json" with { type: "json" };
