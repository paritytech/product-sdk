// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Runs `vectors/v1.json`, the file every implementation of the payment format
 * shares. The agreement step is pinned to RFC 7748 §6.1 and the AEAD framing to
 * RFC 8439 §2.8.2, so drift from the Polkadot App sender fails here.
 */
import { x25519 } from "@noble/curves/ed25519";
import { bytesToHex, hexToBytes } from "@parity/product-sdk-crypto";
import { describe, expect, it } from "vitest";

import { AmountError, parseAmount } from "./amount.js";
import { encodePaymentDataV1, PaymentFormatError } from "./codec.js";
import { aeadKey, decryptPayment, encryptPayment, PaymentDecryptError } from "./encryption.js";
import { paymentPublicKey } from "./keys.js";
import { buildPaymentLink, paymentTopic } from "./link.js";
import vectors from "./vectors/v1.json" with { type: "json" };

const { cheque } = vectors;
const merchantPrivateKey = hexToBytes(cheque.inputs.merchantPrivKey);
const merchantPublicKey = hexToBytes(cheque.inputs.merchantPubKey);
const ephemeralPrivateKey = hexToBytes(cheque.inputs.ephemeralPrivKey);
const payment = {
    amount: cheque.payload.amount,
    timestamp: BigInt(cheque.payload.timestampMs),
    coins: cheque.payload.coins.map(hexToBytes),
    id: cheque.payload.id,
};

describe("payer side reproduces the App's bytes", () => {
    it("agrees on the RFC 7748 §6.1 shared secret", () => {
        expect(bytesToHex(x25519.getSharedSecret(ephemeralPrivateKey, merchantPublicKey))).toBe(
            cheque.intermediate.sharedSecret,
        );
    });

    it("derives the same AEAD key on both sides", () => {
        expect(bytesToHex(aeadKey(ephemeralPrivateKey, merchantPublicKey))).toBe(
            cheque.intermediate.aeadKey,
        );
        expect(
            bytesToHex(aeadKey(merchantPrivateKey, hexToBytes(cheque.wire.ephemeralPubKey))),
        ).toBe(cheque.intermediate.aeadKey);
    });

    it("encodes the committed plaintext and encrypts to the committed statement data", () => {
        expect(bytesToHex(encodePaymentDataV1(payment))).toBe(cheque.wire.plaintextScale);
        const data = encryptPayment({
            publicKey: merchantPublicKey,
            payment,
            ephemeralPrivateKey,
            nonce: hexToBytes(cheque.inputs.nonce),
        });
        expect(bytesToHex(data)).toBe(cheque.wire.envelopeBytes);
    });
});

describe("merchant side opens it", () => {
    it("decrypts the committed statement data", () => {
        const opened = decryptPayment({
            privateKey: merchantPrivateKey,
            data: hexToBytes(cheque.wire.envelopeBytes),
        });
        expect({ ...opened, coins: opened.coins.map(bytesToHex) }).toEqual({
            ...payment,
            coins: cheque.payload.coins,
        });
    });

    it("recomputes the merchant public key from the stored private key", () => {
        expect(bytesToHex(paymentPublicKey(merchantPrivateKey))).toBe(cheque.inputs.merchantPubKey);
    });

    it("opens a payment framed by hand and encrypted with OpenSSL", () => {
        // From Counter's regression suite: framed without this package's encoder.
        const data = hexToBytes(
            "dd010b0b0b0b0b0b0b0b0b0b0b0b6e974553ec357fb8d21ffde654dbb5ea0d208e5fb3b348f398b11d34a703aaca3e0970bbdaa9994127ac34938a84b098b7307f3e77c9382c6df4067b43eb0af85c6e0c808f6399c497a6c8e353bd46409a5a61f52c270e0a71b15a88a51aea2e7061377994adacf5acba4b13be4feaeaf204c7fd3358fc9c00721881d174278128227ec674f37f7fe97b6d",
        );
        const opened = decryptPayment({ privateKey: new Uint8Array(32).fill(5), data });
        expect(opened.id).toBe("Counter42");
        expect(opened.amount).toBe("12.34");
        expect(opened.coins.map(bytesToHex)).toEqual(["03".repeat(64)]);
    });

    it("passes maxCoins through to the decoder", () => {
        const data = hexToBytes(cheque.wire.envelopeBytes);
        expect(
            decryptPayment({ privateKey: merchantPrivateKey, data, maxCoins: 3 }).coins,
        ).toHaveLength(3);
        expect(() => decryptPayment({ privateKey: merchantPrivateKey, data, maxCoins: 2 })).toThrow(
            PaymentFormatError,
        );
    });

    it.each(vectors.decryptFailures)("refuses: $name", (failure) => {
        let thrown: unknown;
        try {
            decryptPayment({
                privateKey: hexToBytes(failure.merchantPrivKey),
                data: hexToBytes(failure.envelopeBytes),
            });
        } catch (error) {
            thrown = error;
        }
        expect(thrown instanceof PaymentFormatError || thrown instanceof PaymentDecryptError).toBe(
            true,
        );
    });
});

describe("topics", () => {
    it.each(vectors.topics)("derives the topic for $id", ({ id, topic }) => {
        expect(bytesToHex(paymentTopic(id))).toBe(topic);
    });
});

describe("amounts", () => {
    it.each(vectors.amounts.valid)("accepts $input as $canonical", ({ input, canonical }) => {
        expect<string>(parseAmount(input)).toBe(canonical);
    });

    it.each(vectors.amounts.invalid)(
        "refuses $input ($reason) instead of rounding",
        ({ input, reason }) => {
            let thrown: unknown;
            try {
                parseAmount(input);
            } catch (error) {
                thrown = error;
            }
            expect<string | undefined>(
                thrown instanceof AmountError ? thrown.reason : undefined,
            ).toBe(reason);
        },
    );
});

describe("payment links", () => {
    it.each(vectors.deeplinks)(
        "builds the link for $id",
        ({ id, amount, publicKey, link, ...rest }) => {
            const name = "name" in rest ? rest.name : undefined;
            expect(buildPaymentLink({ id, amount, publicKey: hexToBytes(publicKey), name })).toBe(
                link,
            );
        },
    );
});
