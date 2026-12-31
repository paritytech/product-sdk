// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test helpers for `@parity/product-sdk-merchant`.
 *
 * Use `encryptPayment` to build statement data without a phone. The version 1
 * fixture is also available as `@parity/product-sdk-merchant/vectors/v1.json`.
 *
 * @packageDocumentation
 */
import vectors from "./vectors/v1.json" with { type: "json" };

export {
    decodeEncryptedPaymentV1,
    decodePaymentDataV1,
    encodeEncryptedPaymentV1,
    encodePaymentDataV1,
} from "./codec.js";
export { encryptPayment, type EncryptPaymentParams } from "./encryption.js";

export interface PaymentVectorsV1 {
    version: number;
    description: string;
    cheque: {
        description: string;
        inputs: {
            merchantPrivKey: string;
            merchantPubKey: string;
            ephemeralPrivKey: string;
            nonce: string;
        };
        payload: { amount: string; timestampMs: string; coins: string[]; id: string };
        intermediate: { sharedSecret: string; aeadKey: string };
        wire: {
            ephemeralPubKey: string;
            plaintextScale: string;
            ciphertextWithTag: string;
            encryptedData: string;
            envelopeBytes: string;
        };
    };
    decryptFailures: { name: string; merchantPrivKey: string; envelopeBytes: string }[];
    topics: { id: string; topic: string }[];
    amounts: {
        valid: { input: string; canonical: string }[];
        invalid: { input: string; reason: string }[];
    };
    deeplinks: { id: string; amount: string; publicKey: string; name?: string; link: string }[];
}

export const vectorsV1: PaymentVectorsV1 = vectors;
