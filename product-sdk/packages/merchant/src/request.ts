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
import { coinSetKey } from "./coins.js";
import { decryptPayment, PaymentDecryptError } from "./encryption.js";
import { PaymentCoinLimitError } from "./errors.js";
import { assertPaymentKeyLength, generatePaymentKeypair, paymentPublicKey } from "./keys.js";
import { buildPaymentLink, type PaymentLinkParams, paymentTopic } from "./link.js";
import { createWatch, type HostWatch } from "./watch.js";

type HexBytes = `0x${string}`;
type StatementPage = { statements: readonly { data?: HexBytes }[] };

/** The part of the SDK host's Statement Store needed to receive a payment. */
export interface PaymentStatementStore {
    subscribe(filter: { matchAll: HexBytes[] }, callback: (page: StatementPage) => void): HostWatch;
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
    /** Called if the host cannot start or keep the watch open, or a candidate exceeds the coin limit. */
    onError(error: unknown): void;
}

/**
 * Deliver each decrypted payment that matches the request's id and quoted amount once.
 * Deduplication uses the unordered set of coin accounts, not the statement bytes.
 * Different sets can overlap: a candidate that has not settled must not hide a
 * later one. Reopening the subscription can deliver a candidate again. Delivery
 * does not prove settlement.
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
    const delivered = new Set<string>();
    const watch = createWatch((error) => {
        delivered.clear();
        options.onError(error);
    }, "Payment subscription ended");
    watch.start<StatementPage>(
        (next) => store.subscribe({ matchAll: [topic] }, next),
        ({ statements }) => {
            for (const { data } of statements) {
                if (!watch.isActive()) return;
                if (!data?.startsWith("0x")) continue;
                let bytes: Uint8Array;
                try {
                    bytes = hexToBytes(data.slice(2));
                } catch {
                    continue; // Invalid hexadecimal data from a Statement Store adapter.
                }
                let payment: PaymentDataV1;
                try {
                    payment = decryptPayment({ data: bytes, privateKey, maxCoins });
                } catch (error) {
                    if (error instanceof PaymentCoinLimitError) options.onError(error);
                    else if (
                        !(error instanceof PaymentDecryptError) &&
                        !(error instanceof PaymentFormatError)
                    ) {
                        throw error;
                    }
                    continue;
                }
                if (payment.id !== id || payment.amount !== amount) continue;
                const coins = coinSetKey(payment.coins);
                if (coins === undefined || delivered.has(coins)) continue;
                delivered.add(coins);
                onPayment(payment);
            }
        },
    );
    return {
        unsubscribe() {
            watch.unsubscribe();
            delivered.clear();
        },
    };
}
