// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { bytesToHex } from "@parity/product-sdk-crypto";
import { expect, it, vi } from "vitest";

import { collectPayment, type PaymentCollector, type PaymentTopUpStatus } from "./collect.js";
import type { PaymentDataV1 } from "./codec.js";
import { PaymentInputError } from "./errors.js";

const coin = (value: number) => new Uint8Array(64).fill(value);
const payment = (coins = [coin(1), coin(2)], id = "sale42"): PaymentDataV1 => ({
    id,
    amount: "4.50",
    timestamp: 1200n,
    coins,
});

/** A host payment manager that remembers top-up ids, as the host does. */
function host({ refuse }: { refuse?: Error } = {}) {
    const known = new Set<string>();
    const listeners = new Map<string, (status: PaymentTopUpStatus) => void>();
    let interrupt: ((reason?: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const manager = {
        topUp: vi.fn<PaymentCollector["topUp"]>(async ({ id }) => {
            if (refuse) throw refuse;
            if (known.has(id)) {
                throw new Error("payment topUp failed: AlreadyExists", {
                    cause: { tag: "Domain", value: { tag: "V2", value: { tag: "AlreadyExists" } } },
                });
            }
            known.add(id);
        }),
        subscribeTopUpStatus: vi.fn<PaymentCollector["subscribeTopUpStatus"]>((id, callback) => {
            listeners.set(id, callback);
            return {
                unsubscribe,
                onInterrupt(callback) {
                    interrupt = callback;
                    return () => {
                        interrupt = undefined;
                    };
                },
            };
        }),
    };
    return {
        manager,
        unsubscribe,
        report(...statuses: PaymentTopUpStatus[]) {
            for (const [, listener] of listeners) for (const status of statuses) listener(status);
        },
        interrupt(reason?: Error) {
            interrupt?.(reason);
        },
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("collects the coins and reports each state once, ending at paid", async () => {
    const box = host();
    const onUpdate = vi.fn();
    const onError = vi.fn();
    collectPayment(box.manager, payment(), { amount: 4_500_000n, onUpdate, onError });
    await settle();
    expect(box.manager.topUp).toHaveBeenCalledWith({
        id: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        amount: 4_500_000n,
        into: undefined,
        source: {
            tag: "Coins",
            value: { sr25519SecretKeys: [`0x${bytesToHex(coin(1))}`, `0x${bytesToHex(coin(2))}`] },
        },
    });
    box.report(
        { tag: "Detecting" },
        { tag: "Claiming" },
        { tag: "Claimed", value: { finalized: false } },
        { tag: "Claimed", value: { finalized: true } },
        { tag: "Claimed", value: { finalized: true } },
    );
    expect(onUpdate.mock.calls).toEqual([
        [{ state: "collecting" }],
        [{ state: "confirming" }],
        [{ state: "paid" }],
    ]);
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
});

it("follows the first collection when the same payment is collected again", async () => {
    const box = host();
    const first = vi.fn();
    const again = vi.fn();
    const onError = vi.fn();
    collectPayment(box.manager, payment(), { amount: 4_500_000n, onUpdate: first, onError });
    await settle();
    // Reopened after a restart: the same payment, its coins in another order.
    collectPayment(box.manager, payment([coin(2), coin(1)]), {
        amount: 4_500_000n,
        onUpdate: again,
        onError,
    });
    await settle();
    const [[firstTopUp], [secondTopUp]] = box.manager.topUp.mock.calls;
    expect(secondTopUp!.id).toBe(firstTopUp!.id);
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(again).toHaveBeenCalledWith({ state: "paid" });
    expect(onError).not.toHaveBeenCalled();
});

it("never lets coins collected for one sale pay for another", async () => {
    const box = host();
    const options = { amount: 4_500_000n, onUpdate: vi.fn(), onError: vi.fn() };
    collectPayment(box.manager, payment(), options);
    collectPayment(box.manager, payment(undefined, "sale43"), options);
    collectPayment(box.manager, payment(), { ...options, amount: 1n });
    await settle();
    const ids = box.manager.topUp.mock.calls.map(([request]) => request.id);
    expect(new Set(ids).size).toBe(3);
    expect(options.onError).not.toHaveBeenCalled();
});

it("ends at short or failed without marking the sale paid", async () => {
    for (const [status, update] of [
        [
            { tag: "ClaimedPartially", value: { actualClaimed: 4_000_000n } },
            { state: "short", collected: 4_000_000n },
        ],
        [{ tag: "NotClaimed" }, { state: "failed" }],
    ] as const) {
        const box = host();
        const onUpdate = vi.fn();
        collectPayment(box.manager, payment(), { amount: 4_500_000n, onUpdate, onError: vi.fn() });
        await settle();
        box.report({ tag: "Claiming" }, status, { tag: "Claimed", value: { finalized: true } });
        expect(onUpdate.mock.calls).toEqual([[{ state: "collecting" }], [update]]);
    }
});

it("reports a refused collection or an ended status stream as an error", async () => {
    const refused = new Error("payment topUp failed: SourceBusy");
    const busy = host({ refuse: refused });
    const onError = vi.fn();
    collectPayment(busy.manager, payment(), { amount: 4_500_000n, onUpdate: vi.fn(), onError });
    await settle();
    expect(onError).toHaveBeenCalledWith(refused);
    expect(busy.manager.subscribeTopUpStatus).not.toHaveBeenCalled();

    const box = host();
    const lost = new Error("Host closed the subscription");
    const onUpdate = vi.fn();
    collectPayment(box.manager, payment(), { amount: 4_500_000n, onUpdate, onError });
    await settle();
    box.interrupt(lost);
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(onError).toHaveBeenLastCalledWith(lost);
    expect(onUpdate).not.toHaveBeenCalled();
});

it("stops before following when unsubscribed while the host takes the collection", async () => {
    const box = host();
    const collection = collectPayment(box.manager, payment(), {
        amount: 4_500_000n,
        onUpdate: vi.fn(),
        onError: vi.fn(),
    });
    collection.unsubscribe();
    await settle();
    expect(box.manager.subscribeTopUpStatus).not.toHaveBeenCalled();
});

it("refuses a non-positive amount, no coins, or a repeated coin before contacting the host", () => {
    const box = host();
    const options = { amount: 4_500_000n, onUpdate: vi.fn(), onError: vi.fn() };
    expect(() => collectPayment(box.manager, payment(), { ...options, amount: 0n })).toThrow(
        PaymentInputError,
    );
    expect(() => collectPayment(box.manager, payment([]), options)).toThrow(PaymentInputError);
    expect(() => collectPayment(box.manager, payment([coin(1), coin(1)]), options)).toThrow(
        PaymentInputError,
    );
    expect(box.manager.topUp).not.toHaveBeenCalled();
});
