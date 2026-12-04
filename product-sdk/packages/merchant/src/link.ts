// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256 } from "@parity/product-sdk-crypto";

import { parseAmount } from "./amount.js";
import { X25519_KEY_BYTES } from "./keys.js";

/** The Polkadot App opens links under this prefix in its native payment flow. */
export const PAYMENT_LINK_BASE = "polkadotapp://pay/cheque";

const PAYMENT_ID = /^[a-zA-Z0-9]+$/;
// Shared with the Polkadot App; changing it breaks topic agreement.
const TOPIC_PREFIX = new TextEncoder().encode("pay-w3s:");

/** What a payment link carries. */
export interface PaymentLinkParams {
    /** Payment id, letters and digits only. The App refuses anything else. */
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
 * @throws If the id is not alphanumeric or the key is not 32 bytes.
 * @throws {AmountError} If the amount is not payable.
 *
 * @example
 * ```ts
 * const keypair = generatePaymentKeypair();
 * const link = buildPaymentLink({ id: "sale42", amount: "4.50", publicKey: keypair.publicKey });
 * ```
 */
export function buildPaymentLink(params: PaymentLinkParams): string {
    if (!PAYMENT_ID.test(params.id)) {
        throw new Error(`payment id must be non-empty alphanumeric: ${JSON.stringify(params.id)}`);
    }
    if (params.publicKey.length !== X25519_KEY_BYTES) {
        throw new Error(
            `key must be a raw ${X25519_KEY_BYTES}-byte X25519 public key (got ${params.publicKey.length})`,
        );
    }
    const search = new URLSearchParams({
        id: params.id,
        amount: parseAmount(params.amount),
        key: base64url(params.publicKey),
    });
    const name = params.name?.trim();
    if (name) search.set("name", name);
    return `${PAYMENT_LINK_BASE}?${search.toString()}`;
}

/**
 * The statement-store topic the App publishes a payment under:
 * `blake2b-256("pay-w3s:" ‖ id)`. Subscribe to it after showing the link.
 */
export function paymentTopic(id: string): Uint8Array {
    const idBytes = new TextEncoder().encode(id);
    const input = new Uint8Array(TOPIC_PREFIX.length + idBytes.length);
    input.set(TOPIC_PREFIX, 0);
    input.set(idBytes, TOPIC_PREFIX.length);
    return blake2b256(input);
}

function base64url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
