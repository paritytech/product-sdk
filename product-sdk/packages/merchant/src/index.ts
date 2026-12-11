// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Create and receive Polkadot Pay requests. Receiving a payment candidate
 * does not collect its coins or prove settlement.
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
