// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from "./fixtures";
import { waitForAppReady } from "./helpers";

test.describe("@parity/product-sdk-signer — testHost.switchAccount", () => {
    test("host account switch moves the product to the new session's account", async ({ testHost }) => {
        const frame = await waitForAppReady(testHost);

        const beforeAddress = await frame
            .locator('[data-testid="selected-address"]')
            .textContent();
        expect(beforeAddress).toBeTruthy();

        await testHost.switchAccount("charlie");

        // `waitForConnection()` would hang: it polls the host's view of the
        // product link, which only moves when a frame arrives from the product,
        // and a live switch sends none. The core instead pushes the switch down
        // `account.connectionStatusSubscribe()` as a sign-out and a sign-in, and
        // HostProvider fetches the new session's account on the sign-in. Nothing
        // pins a product to a chosen account any more, so the switch reaches the
        // product: a stable address here would mean the host never applied it.
        await expect
            .poll(() => frame.locator('[data-testid="selected-address"]').textContent(), {
                timeout: 30_000,
            })
            .not.toEqual(beforeAddress);

        await expect(frame.locator('[data-testid="connection-status"]')).toHaveText("connected");
    });
});
