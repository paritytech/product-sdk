// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, hexToBytes } from "@parity/product-sdk-crypto";

import { type Amount, parseAmount } from "./amount.js";
import {
    type DecodePaymentOptions,
    PaymentFormatError,
    resolveMaxCoins,
    type PaymentDataV1,
} from "./codec.js";
import { decryptPayment, PaymentDecryptError } from "./encryption.js";
import { PaymentCoinLimitError, ProductMerchantError } from "./errors.js";
import { assertPaymentKeyLength, generatePaymentKeypair, paymentPublicKey } from "./keys.js";
import { buildPaymentLink, type PaymentLinkParams, paymentTopic } from "./link.js";

type HexBytes = `0x${string}`;

/** The part of the SDK host's Statement Store needed to receive a payment. */
export interface PaymentStatementStore {
    subscribe(
        filter: { matchAll: HexBytes[] },
        callback: (page: { statements: readonly { data?: HexBytes }[] }) => void,
    ): {
        unsubscribe(): void;
        onInterrupt(callback: (reason?: unknown) => void): () => void;
    };
}

export interface CreatePaymentRequestParams extends Omit<PaymentLinkParams, "publicKey"> {
    /** Supply the original key to reopen an existing request; omit for a new sale. */
    privateKey?: Uint8Array;
}

export interface MerchantPaymentRequest {
    readonly id: string;
    readonly amount: Amount;
    readonly link: string;
    /** Keep in private storage, never alongside a publicly displayed link. */
    readonly privateKey: Uint8Array;
}

/** Build a link and the matching receive state. Save the request before showing the link. */
export function createPaymentRequest({
    id,
    amount: inputAmount,
    name,
    privateKey: savedKey,
}: CreatePaymentRequestParams): MerchantPaymentRequest {
    const amount = parseAmount(inputAmount);
    const { publicKey, privateKey } = savedKey
        ? { publicKey: paymentPublicKey(savedKey), privateKey: savedKey }
        : generatePaymentKeypair();
    return { id, amount, privateKey, link: buildPaymentLink({ id, amount, name, publicKey }) };
}

export interface SubscribePaymentOptions extends DecodePaymentOptions {
    /** Called if the subscription ends or a candidate exceeds the configured coin limit. */
    onError(error: unknown): void;
}

/**
 * Deliver each decrypted payment that matches the request's id and quoted amount once.
 * One payment can arrive in several encodings, so payments are told apart by their
 * coins: a candidate with no coins, a repeated coin, or a coin already delivered is
 * skipped. A reopened subscription can deliver a payment again; {@link collectPayment}
 * follows the earlier collection in that case. Delivery does not prove settlement.
 */
export function subscribePayment(
    store: PaymentStatementStore,
    request: MerchantPaymentRequest,
    onPayment: (payment: PaymentDataV1) => void,
    options: SubscribePaymentOptions,
): { unsubscribe(): void } {
    const { id, amount, privateKey } = request;
    assertPaymentKeyLength(privateKey, "private");
    const maxCoins = resolveMaxCoins(options.maxCoins);
    const topic: HexBytes = `0x${bytesToHex(paymentTopic(id))}`;
    let active = true;
    const delivered = new Set<string>();
    const subscription = store.subscribe({ matchAll: [topic] }, ({ statements }) => {
        for (const { data } of statements) {
            if (!active) return;
            if (data === undefined) continue;
            let payment: PaymentDataV1;
            try {
                payment = decryptPayment({ data: hexToBytes(data.slice(2)), privateKey, maxCoins });
            } catch (error) {
                if (error instanceof PaymentCoinLimitError) options.onError(error);
                else if (
                    !(error instanceof PaymentDecryptError || error instanceof PaymentFormatError)
                )
                    throw error;
                continue;
            }
            if (payment.id !== id || payment.amount !== amount) continue;
            const coins = payment.coins.map((coin) => bytesToHex(coin));
            if (coins.length === 0 || new Set(coins).size !== coins.length) continue;
            if (coins.some((coin) => delivered.has(coin))) continue;
            for (const coin of coins) delivered.add(coin);
            onPayment(payment);
        }
    });
    const removeInterrupt = subscription.onInterrupt((reason) => {
        active = false;
        options.onError(reason ?? new ProductMerchantError("Payment subscription ended"));
    });
    return {
        unsubscribe() {
            active = false;
            removeInterrupt();
            subscription.unsubscribe();
        },
    };
}
