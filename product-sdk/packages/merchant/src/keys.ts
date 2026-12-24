// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { x25519 } from "@noble/curves/ed25519";
import { isBytes } from "@noble/curves/utils";

import { PaymentInputError } from "./errors.js";

/** X25519 private keys, public keys and agreement outputs are all 32 bytes. */
export const X25519_KEY_BYTES = 32;

/**
 * The X25519 keypair of one payment. The raw 32-byte public key (RFC 7748
 * u-coordinate, no prefix) goes in the payment link. Keep the private key until
 * the payment arrives; it opens the payment.
 */
export interface PaymentKeypair {
    readonly privateKey: Uint8Array;
    readonly publicKey: Uint8Array;
}

/** Make a fresh keypair for one payment. Never reuse it for another. */
export function generatePaymentKeypair(): PaymentKeypair {
    const privateKey = x25519.utils.randomPrivateKey();
    return { privateKey, publicKey: paymentPublicKey(privateKey) };
}

/**
 * The public key of a payment's private key, for rebuilding its link from a
 * stored private key.
 *
 * @throws {PaymentInputError} If the private key is not 32 bytes.
 */
export function paymentPublicKey(privateKey: Uint8Array): Uint8Array {
    assertPaymentKeyLength(privateKey, "private");
    return x25519.getPublicKey(privateKey);
}

export function assertPaymentKeyLength(key: Uint8Array, kind: "public" | "private"): void {
    if (!isBytes(key)) throw new PaymentInputError(`${kind} key must be a Uint8Array`);
    if (key.length !== X25519_KEY_BYTES) {
        throw new PaymentInputError(
            `${kind} key must be ${X25519_KEY_BYTES} bytes (got ${key.length})`,
        );
    }
}
