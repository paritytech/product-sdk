// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { x25519 } from "@noble/curves/ed25519";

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
 * @throws If the private key is not 32 bytes.
 */
export function paymentPublicKey(privateKey: Uint8Array): Uint8Array {
    if (privateKey.length !== X25519_KEY_BYTES) {
        throw new Error(`private key must be ${X25519_KEY_BYTES} bytes (got ${privateKey.length})`);
    }
    return x25519.getPublicKey(privateKey);
}
