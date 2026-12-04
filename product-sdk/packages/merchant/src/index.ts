// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * @parity/product-sdk-merchant — the merchant side of Polkadot Pay.
 *
 * A merchant shows a payment link as a QR code. The Polkadot App pays it by
 * publishing an encrypted payment to the statement store under the link's
 * topic. The merchant opens that payment and collects its coins.
 *
 * This package covers the link, the topic, and opening the payment. It needs
 * no host, so it runs in a product, a server or a script. Subscribing to the
 * statement store, keeping keys and collecting the coins stay with the caller.
 *
 * @example
 * ```ts
 * import { buildPaymentLink, decryptPayment, generatePaymentKeypair, paymentTopic } from "@parity/product-sdk-merchant";
 *
 * const keypair = generatePaymentKeypair();
 * const link = buildPaymentLink({ id: "sale42", amount: "4.50", publicKey: keypair.publicKey, name: "Coffee Corner" });
 * // Show `link` as a QR code and subscribe to paymentTopic("sale42"). For each statement:
 * const payment = decryptPayment({ privateKey: keypair.privateKey, data: statementData });
 * if (payment.id === "sale42" && payment.amount === "4.50") {
 *     // collect payment.coins
 * }
 * ```
 *
 * @packageDocumentation
 */
export * from "./amount.js";
export * from "./codec.js";
export { decryptPayment, PaymentDecryptError, type DecryptPaymentParams } from "./encryption.js";
export * from "./keys.js";
export * from "./link.js";
