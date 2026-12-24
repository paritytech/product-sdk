// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex } from "@parity/product-sdk-crypto";

import type { PaymentDataV1 } from "./codec.js";
import { coinSetKey } from "./coins.js";
import { PaymentInputError } from "./errors.js";
import { assertPaymentId } from "./link.js";
import { createWatch, type HostWatch } from "./watch.js";

type HexBytes = `0x${string}`;

const MAIN_PURSE = 0xffff_ffff;
const MAX_BALANCE = (1n << 128n) - 1n;
const encoder = new TextEncoder();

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
    subscribeTopUpStatus(id: HexBytes, callback: (status: PaymentTopUpStatus) => void): HostWatch;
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
    /** Purse to credit, if the host supports custom purses; omit for the main purse. */
    into?: number;
    onUpdate(update: CollectionUpdate): void;
    /** Called if the host refuses the collection or its status stream ends early. */
    onError(error: unknown): void;
}

/** Isolate host results by sale, amount, destination and candidate, independently of wire bytes. */
function collectionId(saleId: string, coins: string, amount: bigint, purse: number): HexBytes {
    const input = `pay-w3s-collect:${saleId}:${amount}:${purse}:${coins}`;
    return `0x${bytesToHex(blake2b256(encoder.encode(input)))}`;
}

function tagged(value: unknown, tag: string): value is { tag: string; value?: unknown } {
    return typeof value === "object" && value !== null && "tag" in value && value.tag === tag;
}

/** The released SDK host preserves the TrUAPI call error as `Error.cause`. */
function isAlreadyExists(error: unknown): boolean {
    const cause = error instanceof Error ? error.cause : undefined;
    return (
        tagged(cause, "Domain") &&
        tagged(cause.value, "V2") &&
        tagged(cause.value.value, "AlreadyExists")
    );
}

// A concurrent retry must not follow the status before the original host start
// has finished. Coalesce only this local start, not the outcome or the listeners.
const starts = new WeakMap<PaymentCollector, Map<HexBytes, Promise<void>>>();

function startTopUp(
    manager: PaymentCollector,
    id: HexBytes,
    amount: bigint,
    purse: number,
    coins: readonly Uint8Array[],
): Promise<void> {
    let pending = starts.get(manager);
    if (!pending) {
        pending = new Map();
        starts.set(manager, pending);
    }
    const existing = pending.get(id);
    if (existing) return existing;
    const topUp = pending;
    const sr25519SecretKeys = coins.map((coin) => `0x${bytesToHex(coin)}` as const);
    const started = (async () => {
        try {
            await manager.topUp({
                id,
                amount,
                into: purse === MAIN_PURSE ? undefined : purse,
                source: { tag: "Coins", value: { sr25519SecretKeys } },
            });
        } catch (error) {
            if (!isAlreadyExists(error)) throw error;
        }
    })().finally(() => {
        topUp.delete(id);
    });
    topUp.set(id, started);
    return started;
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
 * Collect a payment's coins through the host and report status changes.
 * Retry with the same payment, amount and purse to follow the collection if the
 * host already accepted it. Unsubscribing stops updates, not the host's collection.
 *
 * @throws {PaymentInputError} If the id, amount or purse is invalid, or the payment
 * has no coins or contains an invalid or repeated coin.
 */
export function collectPayment(
    manager: PaymentCollector,
    payment: PaymentDataV1,
    { amount, into, onUpdate, onError }: CollectPaymentOptions,
): { unsubscribe(): void } {
    assertPaymentId(payment.id);
    if (typeof amount !== "bigint" || amount <= 0n || amount > MAX_BALANCE) {
        throw new PaymentInputError("amount must be a positive u128");
    }
    const purse = into ?? MAIN_PURSE;
    if (!Number.isInteger(purse) || purse < 0 || purse > MAIN_PURSE) {
        throw new PaymentInputError("purse must be a u32");
    }
    const coins = coinSetKey(payment.coins);
    if (coins === undefined) throw new PaymentInputError("payment must have valid, distinct coins");
    const id = collectionId(payment.id, coins, amount, purse);

    const watch = createWatch(onError, "Collection status ended");
    void startTopUp(manager, id, amount, purse, payment.coins).then(() => {
        let last: CollectionUpdate["state"] | undefined;
        watch.start<PaymentTopUpStatus>(
            (next) => manager.subscribeTopUpStatus(id, next),
            (status) => {
                const update = toUpdate(status);
                if (update.state === last) return;
                last = update.state;
                if (update.state !== "collecting" && update.state !== "confirming") {
                    watch.unsubscribe();
                }
                onUpdate(update);
            },
        );
    }, watch.fail);

    return { unsubscribe: watch.unsubscribe };
}
