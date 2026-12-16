// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { ed25519 } from "@noble/curves/ed25519";
import { bytesToNumberLE, isBytes, numberToBytesLE } from "@noble/curves/utils";
import { blake2b256, bytesToHex } from "@parity/product-sdk-crypto";

import { COIN_SECRET_BYTES } from "./codec.js";

const encoder = new TextEncoder();

/** A sorted fingerprint of the coin accounts, rejecting empty, invalid or repeated coins. */
export function coinSetKey(coins: readonly Uint8Array[]): string | undefined {
    if (coins.length === 0) return undefined;
    const identities = new Set<string>();
    for (const coin of coins) {
        if (!isBytes(coin) || coin.length !== COIN_SECRET_BYTES) return undefined;
        // Match the host's sr25519_secret_from_bytes: canonical schnorrkel scalar first,
        // then the legacy Ed25519-style scalar divided by the cofactor. The nonce bytes
        // affect signatures but not the coin account. Keep only hashes of the scalars.
        const raw = coin.subarray(0, 32);
        const scalar = bytesToNumberLE(raw);
        const order = ed25519.CURVE.n;
        let identity: Uint8Array;
        if (scalar < order) {
            identity = blake2b256(raw);
        } else {
            const canonical = scalar >> 3n;
            if (canonical >= order) return undefined;
            const bytes = numberToBytesLE(canonical, 32);
            identity = blake2b256(bytes);
            bytes.fill(0);
        }
        const key = bytesToHex(identity);
        if (identities.has(key)) return undefined;
        identities.add(key);
    }
    return bytesToHex(blake2b256(encoder.encode([...identities].sort().join(""))));
}
