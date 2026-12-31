// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import { hexToBytes } from "@parity/product-sdk-crypto";

import {
    decodeEncryptedPaymentV1,
    decodePaymentDataV1,
    encodeEncryptedPaymentV1,
    encodePaymentDataV1,
    MAX_COINS_PER_PAYMENT,
    type PaymentDataV1,
    PaymentFormatError,
} from "./codec.js";
import { decryptPayment } from "./encryption.js";
import { PaymentCoinLimitError, PaymentInputError } from "./errors.js";

const coin = (fill: number) => new Uint8Array(64).fill(fill);

describe("PaymentDataV1", () => {
    it("round-trips a multi-coin payment", () => {
        const payment: PaymentDataV1 = {
            amount: "5.00",
            timestamp: 1_700_000_000_000n,
            coins: [coin(1), coin(2), coin(3), coin(4)],
            id: "SN-1/TX-9",
        };
        expect(decodePaymentDataV1(encodePaymentDataV1(payment))).toEqual(payment);
    });

    it("keeps decoded coin bytes after the source Buffer is overwritten", () => {
        const bytes = Buffer.from(
            encodePaymentDataV1({ amount: "1.00", timestamp: 0n, coins: [coin(7)], id: "x" }),
        );
        const opened = decodePaymentDataV1(bytes);
        bytes.fill(0);
        expect(opened.coins).toEqual([coin(7)]);
    });

    it("keeps the largest u64 timestamp", () => {
        const payment = {
            amount: "163.83",
            timestamp: 2n ** 64n - 1n,
            coins: [coin(0xff)],
            id: "x",
        };
        expect(decodePaymentDataV1(encodePaymentDataV1(payment)).timestamp).toBe(2n ** 64n - 1n);
    });

    it("refuses an amount that is not X.YY", () => {
        for (const amount of ["12.3", "12.345", "12", "12,34", "1e2.00", ".50", "-1.00"]) {
            expect(() =>
                encodePaymentDataV1({ amount, timestamp: 1n, coins: [coin(1)], id: "x" }),
            ).toThrow(PaymentFormatError);
        }
    });

    it("refuses coins that are not 64-byte secrets", () => {
        for (const length of [31, 32, 63, 65]) {
            expect(() =>
                encodePaymentDataV1({
                    amount: "1.00",
                    timestamp: 1n,
                    coins: [new Uint8Array(length)],
                    id: "x",
                }),
            ).toThrow(PaymentFormatError);
        }
        const legacy32 = new Uint8Array([
            0x10,
            ...new TextEncoder().encode("1.00"),
            ...new Uint8Array(8),
            0x04,
            0x80,
            ...new Uint8Array(32),
            0x04,
            ...new TextEncoder().encode("x"),
        ]);
        expect(() => decodePaymentDataV1(legacy32)).toThrow(PaymentFormatError);
    });
});

describe("EncryptedPaymentV1", () => {
    it("writes the 32-byte key without a length prefix", () => {
        const envelope = {
            encryptedData: new Uint8Array([1, 2, 3, 4, 5]),
            ephemeralPublicKey: new Uint8Array(32).fill(7),
        };
        const bytes = encodeEncryptedPaymentV1(envelope);
        expect(bytes.length).toBe(1 + 5 + 32);
        expect(decodeEncryptedPaymentV1(bytes)).toEqual(envelope);
    });

    it("refuses a 65-byte P-256 key and truncated bytes", () => {
        expect(() =>
            encodeEncryptedPaymentV1({
                encryptedData: new Uint8Array([1]),
                ephemeralPublicKey: new Uint8Array(65),
            }),
        ).toThrow(PaymentFormatError);
        expect(() =>
            decodeEncryptedPaymentV1(new Uint8Array([0x04, 0xaa, ...new Uint8Array(31)])),
        ).toThrow(PaymentFormatError);
    });
});

describe("strict decoding", () => {
    // "12.34" then a zero u64 timestamp: everything before the coin count.
    const head = "1431322e33340000000000000000";
    const encodeWith = (count: number) =>
        encodePaymentDataV1({
            amount: "12.34",
            timestamp: 0n,
            coins: Array.from({ length: count }, (_, i) => coin(i)),
            id: "x",
        });

    it.each(["0502", "feffffff", "03ffffffff"])(
        "refuses the oversized coin count %s before reading coins",
        (count) => {
            expect(() => decodePaymentDataV1(hexToBytes(`${head}${count}`))).toThrow(
                PaymentFormatError,
            );
        },
    );

    it("accepts the default coin limit and refuses one more", () => {
        expect(decodePaymentDataV1(encodeWith(MAX_COINS_PER_PAYMENT)).coins).toHaveLength(128);
        expect(() => decodePaymentDataV1(encodeWith(MAX_COINS_PER_PAYMENT + 1))).toThrow(
            PaymentCoinLimitError,
        );
    });

    it("reports an over-limit count separately from malformed data", () => {
        const valid = encodeWith(3);
        expect(() => decodePaymentDataV1(valid, { maxCoins: 2 })).toThrow(
            expect.objectContaining({
                name: "PaymentCoinLimitError",
                count: 3,
                maxCoins: 2,
            }),
        );
        expect(() => decodePaymentDataV1(valid.subarray(0, 25), { maxCoins: 2 })).toThrow(
            PaymentFormatError,
        );
    });

    it.each([0, 63, 65])("refuses a %i-byte coin", (length) => {
        const prefix = length < 64 ? (length << 2).toString(16).padStart(2, "0") : "0501";
        const bytes = hexToBytes(`${head}04${prefix}${"00".repeat(length)}0478`);
        expect(() => decodePaymentDataV1(bytes)).toThrow(PaymentFormatError);
    });

    it("refuses trailing bytes, a non-canonical length and invalid UTF-8", () => {
        const valid = encodeWith(1);
        expect(() => decodePaymentDataV1(new Uint8Array([...valid, 0]))).toThrow(
            PaymentFormatError,
        );
        // Zero coins written as the two-byte compact 0x0100 instead of 0x00.
        expect(() => decodePaymentDataV1(hexToBytes(`${head}01000478`))).toThrow(
            PaymentFormatError,
        );
        expect(() => decodePaymentDataV1(hexToBytes(`${head}0004ff`))).toThrow(PaymentFormatError);
    });

    it("refuses trailing, truncated and empty statement data", () => {
        const valid = encodeEncryptedPaymentV1({
            encryptedData: new Uint8Array(40),
            ephemeralPublicKey: new Uint8Array(32).fill(9),
        });
        expect(decodeEncryptedPaymentV1(valid).encryptedData).toHaveLength(40);
        for (const bytes of [
            new Uint8Array([...valid, 0]),
            valid.subarray(0, valid.length - 1),
            new Uint8Array(),
        ]) {
            expect(() => decodeEncryptedPaymentV1(bytes)).toThrow(PaymentFormatError);
        }
    });
});

describe("payment input validation", () => {
    const data = new Uint8Array();
    const privateKey = new Uint8Array(32).fill(7);

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
        "refuses maxCoins %s before reading payment bytes",
        (maxCoins) => {
            expect(() => decodePaymentDataV1(data, { maxCoins })).toThrow(PaymentInputError);
            expect(() => decryptPayment({ privateKey, data, maxCoins })).toThrow(PaymentInputError);
        },
    );

    it("refuses an invalid merchant private key before reading statement data", () => {
        expect(() => decryptPayment({ privateKey: new Uint8Array(31), data })).toThrow(
            PaymentInputError,
        );
    });
});
