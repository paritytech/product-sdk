// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from "./fixtures";
import { waitForAppReady } from "./helpers";

test.describe("@parity/product-sdk-signer — signRaw", () => {
    test("returns a hex signature", async ({ testHost }) => {
        const frame = await waitForAppReady(testHost);

        await frame.locator('[data-testid="raw-input"]').fill("e2e-signer-demo");
        await frame.locator('[data-testid="btn-sign-raw"]').click();

        // Signature hex appears (66 chars = 2 for "0x" + 64-byte sr25519).
        const sigLoc = frame.locator('[data-testid="last-signature"]');
        await expect(sigLoc).toHaveText(/^0x[0-9a-f]+$/i, { timeout: 30_000 });
        const sig = await sigLoc.textContent();
        expect(sig!.length).toBeGreaterThan(2);

        // Button re-enables after the promise resolves.
        await expect(frame.locator('[data-testid="btn-sign-raw"]')).toBeEnabled();
    });

    test("signs with the product's own account without a prompt", async ({ testHost }) => {
        const frame = await waitForAppReady(testHost);
        await testHost.clearSigningLog();

        await frame.locator('[data-testid="raw-input"]').fill("e2e-signer-demo");
        await frame.locator('[data-testid="btn-sign-raw"]').click();
        await expect(frame.locator('[data-testid="last-signature"]')).toHaveText(
            /^0x[0-9a-f]+$/i,
            { timeout: 30_000 },
        );

        // truapi 0.34 signs with a product's own account without asking the user.
        expect(await testHost.getSigningLog()).toEqual([]);
    });
});
