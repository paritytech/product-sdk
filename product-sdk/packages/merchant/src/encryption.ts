// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The payment's encryption, shared with the Polkadot App sender
 * (`CommunicationEncryption`, X25519 since App PR #973):
 *
 *   shared_secret = X25519(merchantPriv, ephemeralPub)                // RFC 7748
 *   aead_key      = HKDF-SHA256(IKM=shared_secret, salt=∅, info=∅, L=32)
 *   plaintext     = ChaCha20-Poly1305-open(aead_key, nonce=blob[0..12], blob[12..])
 *
 * No associated data. A low-order ephemeral key is refused.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519";
import { chachaDecrypt, deriveKey, randomBytes } from "@parity/product-sdk-crypto";

import {
    type DecodePaymentOptions,
    decodeEncryptedPaymentV1,
    decodePaymentDataV1WithLimit,
    encodeEncryptedPaymentV1,
    encodePaymentDataV1,
    type PaymentDataV1,
    resolveMaxCoins,
} from "./codec.js";
import { PaymentInputError, ProductMerchantError } from "./errors.js";
import { assertPaymentKeyLength } from "./keys.js";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const EMPTY = new Uint8Array(0);

/** Thrown when a payment cannot be decrypted with the given key. */
export class PaymentDecryptError extends ProductMerchantError {
    override readonly name = "PaymentDecryptError";
}

/** What {@link decryptPayment} needs. */
export interface DecryptPaymentParams extends DecodePaymentOptions {
    /** The payment's X25519 private key, from {@link generatePaymentKeypair}. */
    privateKey: Uint8Array;
    /** The statement's data field. */
    data: Uint8Array;
}

/**
 * Open a payment candidate the App published for one of your links. Anyone
 * who has seen the link can publish to its topic. Check that `payment.id` and
 * `payment.amount` match the link before collecting the coins, and treat the
 * payment as paid only after you verify settlement.
 *
 * The derived key and plaintext are zeroed before this returns. The caller
 * owns the returned coin bytes.
 *
 * @throws {PaymentInputError} If the merchant private key or `maxCoins` is invalid.
 * @throws {PaymentFormatError} If decoding encounters malformed data.
 * @throws {PaymentDecryptError} If the encrypted data cannot be opened.
 * @throws {PaymentCoinLimitError} If the candidate declares more coins than
 * `maxCoins`. The rest of the payment is not validated.
 */
export function decryptPayment(params: DecryptPaymentParams): PaymentDataV1 {
    assertPaymentKeyLength(params.privateKey, "private");
    const maxCoins = resolveMaxCoins(params.maxCoins);
    const envelope = decodeEncryptedPaymentV1(params.data);
    const blob = envelope.encryptedData;
    if (blob.length < NONCE_BYTES + TAG_BYTES) {
        throw new PaymentDecryptError(`encryptedData too short (got ${blob.length} bytes)`);
    }
    const key = aeadKey(params.privateKey, envelope.ephemeralPublicKey);
    let plaintext: Uint8Array | undefined;
    try {
        try {
            plaintext = chachaDecrypt(
                blob.subarray(NONCE_BYTES),
                key,
                blob.subarray(0, NONCE_BYTES),
            );
        } catch (cause) {
            throw new PaymentDecryptError("ChaCha20-Poly1305 authentication failed", { cause });
        }
        return decodePaymentDataV1WithLimit(plaintext, maxCoins);
    } finally {
        key.fill(0);
        plaintext?.fill(0);
    }
}

/** What {@link encryptPayment} needs. */
export interface EncryptPaymentParams {
    /** The payment's public key, from the link's `key`. */
    publicKey: Uint8Array;
    payment: PaymentDataV1;
    /** Fresh per payment unless a test pins it. */
    ephemeralPrivateKey?: Uint8Array;
    /** Fresh per payment unless a test pins it. */
    nonce?: Uint8Array;
}

/** Build the statement data the App publishes, for tests only. */
export function encryptPayment(params: EncryptPaymentParams): Uint8Array {
    const ephemeralPrivateKey = params.ephemeralPrivateKey ?? x25519.utils.randomPrivateKey();
    assertPaymentKeyLength(ephemeralPrivateKey, "private");
    assertPaymentKeyLength(params.publicKey, "public");
    const nonce = params.nonce ?? randomBytes(NONCE_BYTES);
    if (nonce.length !== NONCE_BYTES) {
        throw new PaymentInputError(`nonce must be ${NONCE_BYTES} bytes (got ${nonce.length})`);
    }
    const key = aeadKey(ephemeralPrivateKey, params.publicKey);
    const sealed = chacha20poly1305(key, nonce).encrypt(encodePaymentDataV1(params.payment));
    const encryptedData = new Uint8Array(NONCE_BYTES + sealed.length);
    encryptedData.set(nonce, 0);
    encryptedData.set(sealed, NONCE_BYTES);
    return encodeEncryptedPaymentV1({
        encryptedData,
        ephemeralPublicKey: x25519.getPublicKey(ephemeralPrivateKey),
    });
}

/** HKDF-SHA256 over the X25519 agreement. Symmetric between the two sides. */
export function aeadKey(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
    let sharedSecret: Uint8Array;
    try {
        // noble refuses a low-order peer key instead of returning the all-zero secret.
        sharedSecret = x25519.getSharedSecret(privateKey, peerPublicKey);
    } catch (cause) {
        throw new PaymentDecryptError("X25519 agreement failed (low-order or malformed key)", {
            cause,
        });
    }
    try {
        return deriveKey(sharedSecret, EMPTY, EMPTY);
    } finally {
        sharedSecret.fill(0);
    }
}
