// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { bytesToHex } from "@parity/product-sdk-crypto";
import { expect, it, vi } from "vitest";

import type { PaymentDataV1 } from "./codec.js";
import { collectPayment, type PaymentCollector, type PaymentTopUpStatus } from "./collect.js";
import { PaymentInputError, ProductMerchantError } from "./errors.js";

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
    const listeners: ((status: PaymentTopUpStatus) => void)[] = [];
    let interrupt: ((reason?: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const removeInterrupt = vi.fn(() => {
        interrupt = undefined;
    });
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
        subscribeTopUpStatus: vi.fn<PaymentCollector["subscribeTopUpStatus"]>((_, callback) => {
            listeners.push(callback);
            return {
                unsubscribe,
                onInterrupt(callback) {
                    interrupt = callback;
                    return removeInterrupt;
                },
            };
        }),
    };
    return {
        manager,
        unsubscribe,
        removeInterrupt,
        report(...statuses: PaymentTopUpStatus[]) {
            for (const listener of listeners) for (const status of statuses) listener(status);
        },
        interrupt(reason?: unknown) {
            interrupt?.(reason);
        },
    };
}

it("collects the coins and reports each state once, ending at paid", async () => {
    const box = host();
    const onUpdate = vi.fn();
    const onError = vi.fn();
    const collection = collectPayment(box.manager, payment(), {
        amount: 4_500_000n,
        onUpdate,
        onError,
    });
    await setImmediate();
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
    collection.unsubscribe();
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(box.removeInterrupt).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
});

it("follows the first collection when the same payment is collected again", async () => {
    const box = host();
    const first = vi.fn();
    const again = vi.fn();
    const onError = vi.fn();
    collectPayment(box.manager, payment(), { amount: 4_500_000n, onUpdate: first, onError });
    await setImmediate();
    // Reopened after a restart: coin order and signing nonces may differ.
    collectPayment(box.manager, payment([coin(2).fill(5, 32), coin(1)]), {
        amount: 4_500_000n,
        onUpdate: again,
        onError,
    });
    await setImmediate();
    const [[firstTopUp], [secondTopUp]] = box.manager.topUp.mock.calls;
    expect(secondTopUp!.id).toBe(firstTopUp!.id);
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(first).toHaveBeenCalledWith({ state: "paid" });
    expect(again).toHaveBeenCalledWith({ state: "paid" });
    expect(onError).not.toHaveBeenCalled();
});

it("isolates the collection by sale, amount, coin set and destination purse", async () => {
    const box = host();
    const options = { amount: 4_500_000n, onUpdate: vi.fn(), onError: vi.fn() };
    collectPayment(box.manager, payment(), options);
    collectPayment(box.manager, payment(undefined, "sale43"), options);
    collectPayment(box.manager, payment(), { ...options, amount: 1n });
    collectPayment(box.manager, payment([coin(1), coin(3)]), options);
    collectPayment(box.manager, payment(), { ...options, into: 0 });
    collectPayment(box.manager, payment(), { ...options, into: 2 });
    await setImmediate();
    collectPayment(box.manager, payment(), { ...options, into: 0xffff_ffff });
    await setImmediate();

    const calls = box.manager.topUp.mock.calls.map(([request]) => request);
    expect(new Set(calls.slice(0, 6).map(({ id }) => id)).size).toBe(6);
    expect(calls.slice(4).map(({ into }) => into)).toEqual([0, 2, undefined]);
    expect(calls[6]?.id).toBe(calls[0]?.id);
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
        await setImmediate();
        box.report({ tag: "Claiming" }, status, { tag: "Claimed", value: { finalized: true } });
        expect(onUpdate.mock.calls).toEqual([[{ state: "collecting" }], [update]]);
    }
});

it("reports a refused collection or an ended status stream as an error", async () => {
    const refused = new Error("payment topUp failed: SourceBusy");
    const busy = host({ refuse: refused });
    const onError = vi.fn();
    collectPayment(busy.manager, payment(), { amount: 4_500_000n, onUpdate: vi.fn(), onError });
    await setImmediate();
    expect(onError).toHaveBeenCalledWith(refused);
    expect(busy.manager.subscribeTopUpStatus).not.toHaveBeenCalled();

    const box = host();
    const lost = new Error("Host closed the subscription");
    const onUpdate = vi.fn();
    const collection = collectPayment(box.manager, payment(), {
        amount: 4_500_000n,
        onUpdate,
        onError,
    });
    await setImmediate();
    box.interrupt(lost);
    box.interrupt(new Error("duplicate"));
    collection.unsubscribe();
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(onError.mock.calls).toEqual([[refused], [lost]]);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(box.removeInterrupt).toHaveBeenCalledOnce();
});

it("allows retry after a synchronous host refusal and after a status setup throw", async () => {
    const box = host();
    const refusal = new Error("Host encoder failed");
    const lost = new Error("Host status could not open");
    box.manager.topUp.mockImplementationOnce(() => {
        throw refusal;
    });
    box.manager.subscribeTopUpStatus.mockImplementationOnce(() => {
        throw lost;
    });
    const onUpdate = vi.fn();
    const onError = vi.fn();
    const options = { amount: 4_500_000n, onUpdate, onError };
    collectPayment(box.manager, payment(), options);
    await setImmediate();
    collectPayment(box.manager, payment(), options);
    await setImmediate();
    collectPayment(box.manager, payment(), options);
    await setImmediate();
    box.report({ tag: "Claimed", value: { finalized: true } });

    expect(onError.mock.calls).toEqual([[refusal], [lost]]);
    expect(onUpdate.mock.calls).toEqual([[{ state: "paid" }]]);
});

it("starts one top-up for overlapping retries, then follows it independently", async () => {
    const box = host();
    const gate = new EventTarget();
    box.manager.topUp.mockImplementationOnce(async () => {
        await once(gate, "accepted");
    });
    const first = vi.fn();
    const second = vi.fn();
    const onError = vi.fn();
    const initial = collectPayment(box.manager, payment(), {
        amount: 1n,
        onUpdate: first,
        onError,
    });
    collectPayment(box.manager, payment(), { amount: 1n, onUpdate: second, onError });
    await setImmediate();
    expect(box.manager.topUp).toHaveBeenCalledOnce();
    expect(box.manager.subscribeTopUpStatus).not.toHaveBeenCalled();
    initial.unsubscribe();
    gate.dispatchEvent(new Event("accepted"));
    await setImmediate();
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ state: "paid" });
    expect(onError).not.toHaveBeenCalled();
});

it("releases an eagerly completed status stream without treating completion as an error", async () => {
    const box = host();
    const remove = vi.fn();
    box.manager.subscribeTopUpStatus.mockImplementationOnce((_, next) => {
        next({ tag: "Claimed", value: { finalized: true } });
        return {
            unsubscribe: box.unsubscribe,
            onInterrupt(callback) {
                callback();
                return remove;
            },
        };
    });
    const onUpdate = vi.fn();
    const onError = vi.fn();
    const collection = collectPayment(box.manager, payment(), { amount: 1n, onUpdate, onError });
    await setImmediate();
    collection.unsubscribe();
    expect(onUpdate.mock.calls).toEqual([[{ state: "paid" }]]);
    expect(onError).not.toHaveBeenCalled();
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
});

it("does not mistake an unfinalized top-up followed by completion for payment", async () => {
    const box = host();
    const onUpdate = vi.fn();
    const onError = vi.fn();
    collectPayment(box.manager, payment(), { amount: 1n, onUpdate, onError });
    await setImmediate();
    box.report({ tag: "Claimed", value: { finalized: false } });
    box.interrupt();
    box.report({ tag: "Claimed", value: { finalized: true } });
    expect(onUpdate.mock.calls).toEqual([[{ state: "confirming" }]]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(ProductMerchantError));
});

it("rejects two encodings of the same sr25519 coin before starting a top-up", () => {
    const canonical = new Uint8Array(64).fill(9, 32);
    canonical[31] = 0x08;
    const legacy = new Uint8Array(64).fill(7, 32);
    legacy[31] = 0x40;
    const box = host();
    const options = { amount: 1n, onUpdate: vi.fn(), onError: vi.fn() };
    expect(() => collectPayment(box.manager, payment([canonical, legacy]), options)).toThrow(
        PaymentInputError,
    );
    expect(box.manager.topUp).not.toHaveBeenCalled();
});

it("stops before following when unsubscribed while the host takes the collection", async () => {
    const box = host();
    const onError = vi.fn();
    const collection = collectPayment(box.manager, payment(), {
        amount: 4_500_000n,
        onUpdate: vi.fn(),
        onError,
    });
    collection.unsubscribe();
    await setImmediate();
    expect(box.manager.subscribeTopUpStatus).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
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
    expect(() => collectPayment(box.manager, payment([coin(255)]), options)).toThrow(
        PaymentInputError,
    );
    expect(() => collectPayment(box.manager, payment([new Uint8Array(63)]), options)).toThrow(
        PaymentInputError,
    );
    expect(() => collectPayment(box.manager, payment(undefined, "sale:42"), options)).toThrow(
        PaymentInputError,
    );
    expect(() =>
        collectPayment(box.manager, payment(), { ...options, amount: 1n << 128n }),
    ).toThrow(PaymentInputError);
    for (const into of [-1, 0x1_0000_0000, 0.5, Number.NaN]) {
        expect(() => collectPayment(box.manager, payment(), { ...options, into })).toThrow(
            PaymentInputError,
        );
    }
    expect(box.manager.topUp).not.toHaveBeenCalled();
});
