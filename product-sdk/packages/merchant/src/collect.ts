// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex } from "@parity/product-sdk-crypto";

import type { PaymentDataV1 } from "./codec.js";
import { PaymentInputError, ProductMerchantError } from "./errors.js";

type HexBytes = `0x${string}`;

/** A top-up's progress as the host reports it. */
export type PaymentTopUpStatus =
    | { tag: "Detecting"; value?: undefined }
    | { tag: "Claiming"; value?: undefined }
    | { tag: "Claimed"; value: { finalized: boolean } }
    | { tag: "ClaimedPartially"; value: { actualClaimed: bigint } }
    | { tag: "NotClaimed"; value?: undefined };

/** The part of the SDK host's payment manager needed to collect a payment. */
export interface PaymentCollector {
    topUp(request: {
        id: HexBytes;
        amount: bigint;
        source: { tag: "Coins"; value: { sr25519SecretKeys: HexBytes[] } };
        into?: number;
    }): Promise<void>;
    subscribeTopUpStatus(
        id: HexBytes,
        callback: (status: PaymentTopUpStatus) => void,
    ): {
        unsubscribe(): void;
        onInterrupt(callback: (reason?: unknown) => void): () => void;
    };
}

/**
 * Where a collection stands. `paid`, `short` and `failed` are final.
 *
 * - `collecting`: the host is waiting for the coins or moving them.
 * - `confirming`: the full amount was moved in a recent block, which can still be undone.
 * - `paid`: the full amount was moved for good. Only this marks the sale paid.
 * - `short`: less than the amount was moved; `collected` is how much, in base units.
 * - `failed`: nothing was moved.
 */
export type CollectionUpdate =
    | { state: "collecting" }
    | { state: "confirming" }
    | { state: "paid" }
    | { state: "short"; collected: bigint }
    | { state: "failed" };

export interface CollectPaymentOptions {
    /** The sale's amount in the purse asset's base units, from the saved order, never from the payment. */
    amount: bigint;
    /** Purse to credit; omitted credits the main purse. */
    into?: number;
    onUpdate(update: CollectionUpdate): void;
    /** Called if the host refuses the collection or its status stream ends early. */
    onError(error: unknown): void;
}

/**
 * The host top-up id for collecting `payment` for `amount`. The same payment always
 * gets the same id, so collecting it again follows the first collection. The sale id
 * and amount are part of it, so coins already collected for one sale never count
 * towards another.
 */
function collectionId(saleId: string, coins: readonly string[], amount: bigint): HexBytes {
    const input = `pay-w3s-collect:${saleId}:${amount}:${[...coins].sort().join(",")}`;
    return `0x${bytesToHex(blake2b256(new TextEncoder().encode(input)))}`;
}

/** The `{ tag, value }` variant's tag and payload, or `undefined` for anything else. */
function variant(value: unknown): { tag: unknown; value: unknown } | undefined {
    if (typeof value !== "object" || value === null || !("tag" in value)) return undefined;
    return { tag: value.tag, value: "value" in value ? value.value : undefined };
}

/**
 * The host answers a top-up id it already knows with the domain error `AlreadyExists`,
 * carried as the thrown error's `cause`: `Domain` → versioned (`V2`) → `AlreadyExists`.
 */
function isAlreadyExists(error: unknown): boolean {
    const cause = error instanceof Error ? variant(error.cause) : undefined;
    if (cause?.tag !== "Domain") return false;
    return variant(variant(cause.value)?.value)?.tag === "AlreadyExists";
}

function toUpdate(status: PaymentTopUpStatus): CollectionUpdate {
    switch (status.tag) {
        case "Detecting":
        case "Claiming":
            return { state: "collecting" };
        case "Claimed":
            return status.value.finalized ? { state: "paid" } : { state: "confirming" };
        case "ClaimedPartially":
            return { state: "short", collected: status.value.actualClaimed };
        case "NotClaimed":
            return { state: "failed" };
    }
}

/**
 * Collect a payment's coins through the host and report each change of state once.
 * Safe to call again for a payment delivered again: it follows the first collection.
 * Stops on its own after a final state.
 *
 * @throws {PaymentInputError} If the amount is not positive, or the payment has no
 * coins or repeats one.
 */
export function collectPayment(
    manager: PaymentCollector,
    payment: PaymentDataV1,
    { amount, into, onUpdate, onError }: CollectPaymentOptions,
): { unsubscribe(): void } {
    if (amount <= 0n) throw new PaymentInputError("amount must be positive");
    const coins = payment.coins.map((coin) => bytesToHex(coin));
    if (coins.length === 0) throw new PaymentInputError("payment has no coins");
    if (new Set(coins).size !== coins.length) throw new PaymentInputError("payment repeats a coin");
    const id = collectionId(payment.id, coins, amount);

    let active = true;
    let stopStatus = () => {};
    const stop = () => {
        active = false;
        stopStatus();
    };
    const fail = (error: unknown) => {
        if (!active) return;
        stop();
        onError(error);
    };

    manager
        .topUp({
            id,
            amount,
            into,
            source: {
                tag: "Coins",
                value: { sr25519SecretKeys: coins.map((coin) => `0x${coin}` as const) },
            },
        })
        .catch((error: unknown) => {
            if (!isAlreadyExists(error)) throw error;
        })
        .then(() => {
            if (!active) return;
            let last: CollectionUpdate["state"] | undefined;
            const subscription = manager.subscribeTopUpStatus(id, (status) => {
                if (!active) return;
                const update = toUpdate(status);
                if (update.state === last) return;
                last = update.state;
                const final = update.state !== "collecting" && update.state !== "confirming";
                if (final) stop();
                onUpdate(update);
            });
            const removeInterrupt = subscription.onInterrupt((reason) =>
                fail(reason ?? new ProductMerchantError("Collection status ended")),
            );
            stopStatus = () => {
                removeInterrupt();
                subscription.unsubscribe();
            };
            if (!active) stopStatus();
        }, fail);

    return { unsubscribe: stop };
}
