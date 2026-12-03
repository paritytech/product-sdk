// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Maps SDK preset chain keys to the host's chain-role identifiers. Everything
 * here is internal to the package.
 */

import type { HostChainIdentifier } from "@parity/product-sdk-host";

/** Host chain-role identifier for each preset chain key. */
export const CHAIN_IDENTIFIERS = {
    assetHub: "AssetHub",
    bulletin: "Bulletin",
    individuality: "People",
} as const satisfies Record<string, HostChainIdentifier>;

if (import.meta.vitest) {
    const { test, expect } = import.meta.vitest;

    test("individuality maps to People", () => {
        // The types cannot prove the right role was picked for the one
        // non-obvious pairing.
        expect(CHAIN_IDENTIFIERS.individuality).toBe("People");
    });
}
