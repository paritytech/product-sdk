// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import {
    decodeEncryptedPaymentV1,
    decodePaymentDataV1,
    encodeEncryptedPaymentV1,
    encodePaymentDataV1,
    type PaymentDataV1,
    PaymentFormatError,
} from "./codec.js";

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
