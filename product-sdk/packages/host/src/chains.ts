// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Shared chain network configuration — single source of truth for
 * chain-specific endpoints used by multiple packages.
 */
import { STACK_BULLETIN_RPCS } from "@parity/product-sdk-descriptors/stacks";

/**
 * Bulletin Chain RPC endpoints per network environment, most preferred first,
 * as each network's signed Trinity stack lists them: `polkadot`, `paseo` (Paseo
 * Next v2), `previewnet` (a step ahead of paseo) and `devnet` (the products
 * devnet on the Paseo testnet).
 */
export const BULLETIN_RPCS: Readonly<
    Record<"polkadot" | "paseo" | "previewnet" | "devnet", readonly string[]>
> = STACK_BULLETIN_RPCS;

/** Default Bulletin Chain endpoint — the first entry under {@link BULLETIN_RPCS}.paseo. */
export const DEFAULT_BULLETIN_ENDPOINT: string = STACK_BULLETIN_RPCS.paseo[0];

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    describe("chains config", () => {
        test("every network lists Bulletin endpoints, all of them wss", () => {
            for (const endpoints of Object.values(BULLETIN_RPCS)) {
                expect(endpoints.length).toBeGreaterThan(0);
                for (const endpoint of endpoints) expect(endpoint).toMatch(/^wss:\/\//);
            }
        });

        test("DEFAULT_BULLETIN_ENDPOINT matches first paseo endpoint", () => {
            expect(DEFAULT_BULLETIN_ENDPOINT).toBe(BULLETIN_RPCS.paseo[0]);
        });
    });
}
