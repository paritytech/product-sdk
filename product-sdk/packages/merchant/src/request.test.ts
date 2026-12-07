// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { bytesToHex } from "@parity/product-sdk-crypto";
import { expect, it, vi } from "vitest";

import { encryptPayment } from "./encryption.js";
import { PaymentCoinLimitError, PaymentInputError } from "./errors.js";
import { paymentPublicKey } from "./keys.js";
import { paymentTopic } from "./link.js";
import { createPaymentRequest, type PaymentStatementStore, subscribePayment } from "./request.js";

function inbox() {
    type Handler = Parameters<PaymentStatementStore["subscribe"]>[1];
    let receive: Handler | undefined;
    let onInterrupt: ((reason?: unknown) => void) | undefined;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn<PaymentStatementStore["subscribe"]>((_, handler) => {
        receive = handler;
        return {
            unsubscribe,
            onInterrupt(callback) {
                onInterrupt = callback;
                return () => {
                    onInterrupt = undefined;
                };
            },
        };
    });
    return {
        store: { subscribe },
        unsubscribe,
        deliver(...statements: Parameters<Handler>[0]["statements"]) {
            receive?.({ statements });
        },
        interrupt(reason?: Error) {
            onInterrupt?.(reason);
        },
    };
}

const sample = { id: "sale42", amount: "4.50", name: "Coffee Corner" };
const coin = (value: number) => new Uint8Array(64).fill(value);

function sentPayment(
    request: ReturnType<typeof createPaymentRequest>,
    { id = sample.id, amount = sample.amount, coins = [coin(7)] } = {},
): { data: `0x${string}` } {
    const data = encryptPayment({
        publicKey: paymentPublicKey(request.privateKey),
        payment: { id, amount, timestamp: 1200n, coins },
    });
    return { data: `0x${bytesToHex(data)}` };
}

it("reopens the same link and delivers only candidates matching the order", () => {
    const original = createPaymentRequest({ ...sample, amount: "4.5" });
    const reopened = createPaymentRequest({ ...sample, privateKey: original.privateKey });
    expect(reopened.link).toBe(original.link);
    const box = inbox();
    const onPayment = vi.fn();
    const onError = vi.fn();
    const subscription = subscribePayment(box.store, reopened, onPayment, { onError });
    expect(box.store.subscribe).toHaveBeenCalledWith(
        { matchAll: [`0x${bytesToHex(paymentTopic(sample.id))}`] },
        expect.any(Function),
    );
    const valid = sentPayment(original);
    box.deliver(
        {},
        { data: "0x" },
        sentPayment(original, { id: "anotherSale" }),
        sentPayment(original, { amount: "3.50" }),
        valid,
    );
    expect(onPayment.mock.calls).toEqual([
        [{ id: sample.id, amount: sample.amount, timestamp: 1200n, coins: [coin(7)] }],
    ]);
    subscription.unsubscribe();
    box.deliver(valid);
    box.interrupt(new Error("Closed"));
    expect(onPayment).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(box.unsubscribe).toHaveBeenCalledOnce();
});

it("reports a coin limit separately, then reports a host interruption", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const onPayment = vi.fn();
    const onError = vi.fn();
    const lost = new Error("Host closed the subscription");
    subscribePayment(box.store, request, onPayment, { maxCoins: 1, onError });
    box.deliver(sentPayment(request, { coins: [coin(2), coin(3)] }));
    expect(onError).toHaveBeenLastCalledWith(expect.any(PaymentCoinLimitError));
    box.deliver(sentPayment(request));
    box.interrupt(lost);
    box.deliver(sentPayment(request));
    expect(onPayment).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenLastCalledWith(lost);
});

it("fails setup before subscribing if the stored merchant key is invalid", () => {
    const request = { ...createPaymentRequest(sample), privateKey: new Uint8Array(31) };
    const box = inbox();
    expect(() => subscribePayment(box.store, request, vi.fn(), { onError: vi.fn() })).toThrow(
        PaymentInputError,
    );
    expect(box.store.subscribe).not.toHaveBeenCalled();
});

it("delivers a payment once however often it arrives, and skips reused or repeated coins", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const onPayment = vi.fn();
    subscribePayment(box.store, request, onPayment, { onError: vi.fn() });
    const coins = [coin(1), coin(2)];
    // Each encryption is fresh bytes for the same payment.
    box.deliver(
        sentPayment(request, { coins }),
        sentPayment(request, { coins: [coin(2), coin(1)] }),
    );
    box.deliver(
        sentPayment(request, { coins: [coin(2), coin(3)] }),
        sentPayment(request, { coins: [coin(4), coin(4)] }),
        sentPayment(request, { coins: [] }),
        sentPayment(request, { coins: [coin(5)] }),
    );
    expect(onPayment.mock.calls.map(([payment]) => payment.coins)).toEqual([coins, [coin(5)]]);
});
