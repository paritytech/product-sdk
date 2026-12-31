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

import { PaymentCoinLimitError, PaymentInputError, ProductMerchantError } from "./errors.js";

/** A coin secret key: a 64-byte sr25519 secret (32-byte scalar ‖ 32-byte nonce). */
export const COIN_SECRET_BYTES = 64;
const ENCODED_COIN_BYTES = 2 + COIN_SECRET_BYTES; // Two-byte SCALE length prefix.

/** Length of the sender's ephemeral X25519 public key. */
export const EPHEMERAL_KEY_BYTES = 32;

/** The decrypted payment. Wire order: amount, timestamp, coins, id. */
export interface PaymentDataV1 {
    /** Canonical decimal with exactly two places, e.g. `"12.50"`. */
    amount: string;
    /** Sender wall-clock time, in Unix milliseconds. */
    timestamp: bigint;
    /** Coin secret keys supplied by the sender, {@link COIN_SECRET_BYTES} bytes each. */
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
export class PaymentFormatError extends ProductMerchantError {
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

/**
 * Default cap on the coins one payment may carry. Coins are powers of two of
 * the asset unit, so the largest payable amount (10000.00) needs at most 74;
 * 128 leaves room for a wallet spending whatever denominations it holds. The
 * cap bounds how many claims a forged payment can make a merchant attempt.
 * It is a merchant policy, not a protocol limit: pass `maxCoins` to change it.
 */
export const MAX_COINS_PER_PAYMENT = 128;

/** Options for {@link decodePaymentDataV1}. */
export interface DecodePaymentOptions {
    /** Positive safe integer. Defaults to {@link MAX_COINS_PER_PAYMENT}. */
    maxCoins?: number;
}

export function resolveMaxCoins(maxCoins = MAX_COINS_PER_PAYMENT): number {
    if (!Number.isSafeInteger(maxCoins) || maxCoins < 1) {
        throw new PaymentInputError("maxCoins must be a positive safe integer");
    }
    return maxCoins;
}

/** Encode a payment. */
export function encodePaymentDataV1(payment: PaymentDataV1): Uint8Array {
    checkWireAmount(payment.amount);
    for (const [i, coin] of payment.coins.entries()) {
        checkCoinLength(coin.length, i);
    }
    return paymentDataV1.enc(payment);
}

/**
 * Decode a payment candidate. The cap is checked before any coin bytes are
 * copied. Decoding does not verify settlement.
 *
 * @throws {PaymentInputError} If `maxCoins` is not a positive safe integer.
 * @throws {PaymentFormatError} If the parser encounters malformed data.
 * @throws {PaymentCoinLimitError} If the candidate declares more coins than
 * `maxCoins` and has enough bytes for that count. The rest is not validated.
 */
export function decodePaymentDataV1(
    bytes: Uint8Array,
    options: DecodePaymentOptions = {},
): PaymentDataV1 {
    return decodePaymentDataV1WithLimit(bytes, resolveMaxCoins(options.maxCoins));
}

/** Decode with a limit already validated by {@link resolveMaxCoins}. */
export function decodePaymentDataV1WithLimit(bytes: Uint8Array, maxCoins: number): PaymentDataV1 {
    const reader = new StrictReader(bytes);
    const amount = reader.string();
    checkWireAmount(amount);
    const timestamp = reader.u64();
    const count = reader.length();
    // Each coin takes ENCODED_COIN_BYTES, and the id needs at least its length prefix.
    reader.requireBytes(count * ENCODED_COIN_BYTES + 1);
    if (count > maxCoins) {
        throw new PaymentCoinLimitError(count, maxCoins);
    }
    const coins: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
        const coinLength = reader.length();
        checkCoinLength(coinLength, i);
        coins.push(reader.copy(coinLength));
    }
    const id = reader.string();
    reader.end();
    return { amount, timestamp, coins, id };
}

/** Encode statement data. */
export function encodeEncryptedPaymentV1(envelope: EncryptedPaymentV1): Uint8Array {
    checkEphemeralKey(envelope.ephemeralPublicKey);
    return encryptedPaymentV1.enc(envelope);
}

/**
 * Decode statement data. The length is checked against the bytes left before
 * anything is read; a non-canonical length and trailing bytes are refused.
 *
 * @throws {PaymentFormatError}
 */
export function decodeEncryptedPaymentV1(bytes: Uint8Array): EncryptedPaymentV1 {
    const reader = new StrictReader(bytes);
    const encryptedData = reader.copy(reader.length());
    const ephemeralPublicKey = reader.copy(EPHEMERAL_KEY_BYTES);
    reader.end();
    return { encryptedData, ephemeralPublicKey };
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Reads SCALE without trusting a length before it is checked against the bytes left. */
class StrictReader {
    private offset = 0;

    constructor(private readonly bytes: Uint8Array) {}

    /** A compact-encoded length in its shortest form, at most the bytes left. */
    length(): number {
        const first = this.take(1)[0];
        let value: number;
        switch (first & 0b11) {
            case 0b00:
                value = first >>> 2;
                break;
            case 0b01: {
                const [, second] = [first, this.take(1)[0]];
                value = (first | (second << 8)) >>> 2;
                if (value < 1 << 6) throw new PaymentFormatError("non-canonical compact length");
                break;
            }
            case 0b10: {
                const rest = this.take(3);
                value = (first | (rest[0] << 8) | (rest[1] << 16) | (rest[2] << 24)) >>> 2;
                if (value < 1 << 14) throw new PaymentFormatError("non-canonical compact length");
                break;
            }
            default:
                // Big-integer mode starts at 2^30, far more than any payment holds.
                throw new PaymentFormatError("compact length too large");
        }
        if (value > this.bytes.length - this.offset) {
            throw new PaymentFormatError(`length ${value} exceeds the bytes left`);
        }
        return value;
    }

    string(): string {
        try {
            return utf8.decode(this.take(this.length()));
        } catch (cause) {
            if (cause instanceof PaymentFormatError) throw cause;
            throw new PaymentFormatError("string is not valid UTF-8", { cause });
        }
    }

    u64(): bigint {
        const bytes = this.take(8);
        return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
    }

    /** The next `length` bytes, copied so they outlive the input. */
    copy(length: number): Uint8Array {
        return new Uint8Array(this.take(length));
    }

    end(): void {
        if (this.offset !== this.bytes.length) {
            throw new PaymentFormatError(
                `${this.bytes.length - this.offset} trailing byte(s) after the payment`,
            );
        }
    }

    requireBytes(length: number): void {
        if (length > this.bytes.length - this.offset) {
            throw new PaymentFormatError("bytes end before the payment does");
        }
    }

    private take(length: number): Uint8Array {
        this.requireBytes(length);
        const out = this.bytes.subarray(this.offset, this.offset + length);
        this.offset += length;
        return out;
    }
}

function checkWireAmount(amount: string): void {
    if (!WIRE_AMOUNT.test(amount)) {
        throw new PaymentFormatError(
            `amount must look like "12.34" (got ${JSON.stringify(amount)})`,
        );
    }
}

function checkCoinLength(length: number, index: number): void {
    if (length !== COIN_SECRET_BYTES) {
        throw new PaymentFormatError(
            `coins[${index}] must be ${COIN_SECRET_BYTES} bytes (got ${length})`,
        );
    }
}

function checkEphemeralKey(key: Uint8Array): void {
    if (key.length !== EPHEMERAL_KEY_BYTES) {
        throw new PaymentFormatError(
            `ephemeralPublicKey must be a raw ${EPHEMERAL_KEY_BYTES}-byte X25519 key (got ${key.length})`,
        );
    }
}
