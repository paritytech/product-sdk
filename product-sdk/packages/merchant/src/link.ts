// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256 } from "@parity/product-sdk-crypto";

import { parseAmount } from "./amount.js";
import { PaymentInputError } from "./errors.js";
import { assertPaymentKeyLength } from "./keys.js";

/** The Polkadot App opens links under this prefix in its native payment flow. */
export const PAYMENT_LINK_BASE = "polkadotapp://pay/cheque";

// Shared with the Polkadot App; changing it breaks topic agreement.
const TOPIC_PREFIX = new TextEncoder().encode("pay-w3s:");

/** What a payment link carries. */
export interface PaymentLinkParams {
    /** A nonempty payment id of ASCII letters and digits. */
    id: string;
    /** Decimal with at most two places, see {@link parseAmount}. */
    amount: string;
    /** Raw 32-byte X25519 public key of this payment. */
    publicKey: Uint8Array;
    /** Payee name the App shows to the payer. */
    name?: string;
}

/**
 * Build the link to show as a QR code:
 * `polkadotapp://pay/cheque?id=<id>&amount=<amount>&key=<base64url key>[&name=<name>]`.
 *
 * @throws {PaymentInputError} If the id or key is invalid.
 * @throws {AmountError} If the amount is not payable.
 *
 * @example
 * ```ts
 * const keypair = generatePaymentKeypair();
 * const link = buildPaymentLink({ id: "sale42", amount: "4.50", publicKey: keypair.publicKey });
 * ```
 */
export function buildPaymentLink(params: PaymentLinkParams): string {
    assertPaymentId(params.id);
    assertPaymentKeyLength(params.publicKey, "public");
    const search = new URLSearchParams({
        id: params.id,
        amount: parseAmount(params.amount),
        key: base64url(params.publicKey),
    });
    const name = params.name?.trim();
    if (name) search.set("name", name);
    return `${PAYMENT_LINK_BASE}?${search.toString().replace(/\+/g, "%20")}`;
}

/**
 * The statement-store topic the App publishes a payment under:
 * `blake2b-256("pay-w3s:" ‖ id)`. Subscribe to it after showing the link.
 *
 * @throws {PaymentInputError} If the id is invalid.
 */
export function paymentTopic(id: string): Uint8Array {
    assertPaymentId(id);
    const idBytes = new TextEncoder().encode(id);
    const input = new Uint8Array(TOPIC_PREFIX.length + idBytes.length);
    input.set(TOPIC_PREFIX, 0);
    input.set(idBytes, TOPIC_PREFIX.length);
    return blake2b256(input);
}

export function assertPaymentId(id: string): void {
    if (id.length === 0 || /[^a-zA-Z0-9]/.test(id)) {
        throw new PaymentInputError("payment id must be nonempty ASCII alphanumeric");
    }
}

function base64url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
