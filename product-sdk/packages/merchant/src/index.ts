// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Create Polkadot Pay requests, receive the payments sent to them, and collect
 * them through the host. Receiving a payment does not prove settlement; only a
 * collection that reaches `paid` does.
 *
 * @packageDocumentation
 */
export {
    AmountError,
    MAX_AMOUNT,
    parseAmount,
    type Amount,
    type AmountErrorReason,
} from "./amount.js";
export {
    collectPayment,
    type CollectionUpdate,
    type CollectPaymentOptions,
    type PaymentCollector,
    type PaymentTopUpStatus,
} from "./collect.js";
export {
    COIN_SECRET_BYTES,
    MAX_COINS_PER_PAYMENT,
    PaymentFormatError,
    type PaymentDataV1,
} from "./codec.js";
export { decryptPayment, PaymentDecryptError, type DecryptPaymentParams } from "./encryption.js";
export { PaymentCoinLimitError, PaymentInputError, ProductMerchantError } from "./errors.js";
export { generatePaymentKeypair, paymentPublicKey, type PaymentKeypair } from "./keys.js";
export { buildPaymentLink, paymentTopic, type PaymentLinkParams } from "./link.js";
export {
    createPaymentRequest,
    subscribePayment,
    type CreatePaymentRequestParams,
    type MerchantPaymentRequest,
    type PaymentStatementStore,
    type SubscribePaymentOptions,
} from "./request.js";
