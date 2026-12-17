// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from "./fixtures";
import { waitForAppReady } from "./helpers";

/**
 * Covers `submitAndWatch(tx, signer, { waitFor: "finalized" })`.
 *
 * The promise must resolve only after a relay-chain-finalized event, not
 * merely best-block inclusion. We assert the blue `.log-finalized` line
 * appears, which is only emitted when `onStatus("finalized")` fires *and*
 * the promise has resolved. Paseo AH finality typically lands in
 * 20–60 s — the 120 s timeout gives comfortable headroom.
 */
test.describe("@parity/product-sdk-tx via Host API — finalized", () => {
    test("waitFor=finalized resolves only after finalization", async ({ testHost }) => {
        const frame = await waitForAppReady(testHost);
        await testHost.clearSigningLog();
        await testHost.clearSentRpc();

        const btn = frame.locator('[data-testid="btn-submit-remark-finalized"]');
        await btn.click();
        await expect(btn).toBeDisabled();

        // "remark-finalized finalized in block #N" is logged *after* the
        // promise resolves, which only happens on the finalized event.
        await expect(frame.locator('[data-testid="tx-log"]')).toContainText(
            /remark-finalized finalized in block #\d+/,
            { timeout: 120_000 },
        );

        // Exactly one extrinsic is broadcast: the finalization wait must not cause a
        // duplicate broadcast or re-sign. The product signs with its own account
        // without a prompt (truapi 0.34).
        expect(await testHost.getSigningLog()).toEqual([]);
        const broadcasts = (await testHost.getSentRpc()).filter(
            (request) => JSON.parse(request).method === "transaction_v1_broadcast",
        );
        expect(broadcasts).toHaveLength(1);

        await expect(btn).toBeEnabled({ timeout: 10_000 });
    });
});
