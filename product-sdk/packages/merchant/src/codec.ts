// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * SCALE codecs for the payment the Polkadot App publishes to the statement
 * store. They mirror the Android sender byte for byte
 * (`PaymentProcessorScale.kt`: `PaymentProcessorPaymentDataV1` and
 * `PaymentProcessorEncryptedPayloadV1`). Field order is the contract.
 * `vectors/v1.json` pins the bytes for every implementation.
 */
import { Bytes, Struct, Vector, str, u64 } from "@polkadot-api/substrate-bindings";

/** A coin secret key: a 64-byte sr25519 secret (32-byte scalar ‖ 32-byte nonce). */
export const COIN_SECRET_BYTES = 64;

/** Length of the sender's ephemeral X25519 public key. */
export const EPHEMERAL_KEY_BYTES = 32;

/** The decrypted payment. Wire order: amount, timestamp, coins, id. */
export interface PaymentDataV1 {
    /** Canonical decimal with exactly two places, e.g. `"12.50"`. */
    amount: string;
    /** Sender wall-clock time when it paid, in unix milliseconds. */
    timestamp: bigint;
    /** Secret keys of the coins that pay, {@link COIN_SECRET_BYTES} each. */
    coins: Uint8Array[];
    /** The payment id from the link. */
    id: string;
}

/** The statement data. Wire order: encryptedData, ephemeralPublicKey. */
export interface EncryptedPaymentV1 {
    /** `nonce(12) ‖ ChaCha20-Poly1305 ciphertext ‖ tag(16)` over SCALE({@link PaymentDataV1}). */
    encryptedData: Uint8Array;
    /** Sender's ephemeral X25519 public key, 32 raw bytes. */
    ephemeralPublicKey: Uint8Array;
}

/** Thrown when bytes do not match the payment format. */
export class PaymentFormatError extends Error {
    override readonly name = "PaymentFormatError";
}

const paymentDataV1 = Struct({
    amount: str,
    timestamp: u64,
    coins: Vector(Bytes()),
    id: str,
});

const encryptedPaymentV1 = Struct({
    encryptedData: Bytes(),
    ephemeralPublicKey: Bytes(EPHEMERAL_KEY_BYTES),
});

// The sender always writes "X.YY": digits, one ".", two digits.
const WIRE_AMOUNT = /^\d+\.\d{2}$/;

/** Encode a payment. */
export function encodePaymentDataV1(payment: PaymentDataV1): Uint8Array {
    checkPaymentData(payment);
    return paymentDataV1.enc(payment);
}

/** Decode a payment. @throws {PaymentFormatError} */
export function decodePaymentDataV1(bytes: Uint8Array): PaymentDataV1 {
    const payment = decodeWith(() => paymentDataV1.dec(bytes));
    checkPaymentData(payment);
    return payment;
}

/** Encode statement data. */
export function encodeEncryptedPaymentV1(envelope: EncryptedPaymentV1): Uint8Array {
    checkEphemeralKey(envelope.ephemeralPublicKey);
    return encryptedPaymentV1.enc(envelope);
}

/** Decode statement data. @throws {PaymentFormatError} */
export function decodeEncryptedPaymentV1(bytes: Uint8Array): EncryptedPaymentV1 {
    const envelope = decodeWith(() => encryptedPaymentV1.dec(bytes));
    checkEphemeralKey(envelope.ephemeralPublicKey);
    return envelope;
}

function decodeWith<T>(decode: () => T): T {
    try {
        return decode();
    } catch (cause) {
        throw new PaymentFormatError("bytes are not a SCALE-encoded payment", { cause });
    }
}

function checkPaymentData(payment: PaymentDataV1): void {
    if (!WIRE_AMOUNT.test(payment.amount)) {
        throw new PaymentFormatError(
            `amount must look like "12.34" (got ${JSON.stringify(payment.amount)})`,
        );
    }
    for (const [i, coin] of payment.coins.entries()) {
        if (coin.length !== COIN_SECRET_BYTES) {
            throw new PaymentFormatError(
                `coins[${i}] must be ${COIN_SECRET_BYTES} bytes (got ${coin.length})`,
            );
        }
    }
}

function checkEphemeralKey(key: Uint8Array): void {
    if (key.length !== EPHEMERAL_KEY_BYTES) {
        throw new PaymentFormatError(
            `ephemeralPublicKey must be a raw ${EPHEMERAL_KEY_BYTES}-byte X25519 key (got ${key.length})`,
        );
    }
}
