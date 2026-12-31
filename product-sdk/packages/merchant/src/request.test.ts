// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, hexToBytes } from "@parity/product-sdk-crypto";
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
    const removeInterrupt = vi.fn(() => {
        onInterrupt = undefined;
    });
    const subscribe = vi.fn<PaymentStatementStore["subscribe"]>((_, handler) => {
        receive = handler;
        return {
            unsubscribe,
            onInterrupt(callback) {
                onInterrupt = callback;
                return removeInterrupt;
            },
        };
    });
    return {
        store: { subscribe },
        unsubscribe,
        removeInterrupt,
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
        { data: "0xzz" },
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
    const watcher = subscribePayment(box.store, request, onPayment, { maxCoins: 1, onError });
    box.deliver(sentPayment(request, { coins: [coin(2), coin(3)] }));
    expect(onError).toHaveBeenLastCalledWith(expect.any(PaymentCoinLimitError));
    box.deliver(sentPayment(request));
    box.interrupt(lost);
    box.deliver(sentPayment(request, { coins: [coin(5)] }));
    box.interrupt(new Error("duplicate"));
    watcher.unsubscribe();
    expect(onPayment).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls).toEqual([[expect.any(PaymentCoinLimitError)], [lost]]);
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(box.removeInterrupt).toHaveBeenCalledOnce();
});

it("fails setup before subscribing if the stored merchant key is invalid", () => {
    const request = { ...createPaymentRequest(sample), privateKey: new Uint8Array(31) };
    const box = inbox();
    expect(() => subscribePayment(box.store, request, vi.fn(), { onError: vi.fn() })).toThrow(
        PaymentInputError,
    );
    expect(box.store.subscribe).not.toHaveBeenCalled();
});

it("deduplicates malleated and re-encrypted candidates without hiding overlapping coin sets", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const onPayment = vi.fn();
    subscribePayment(box.store, request, onPayment, { onError: vi.fn() });
    const coins = [coin(1), coin(2)];
    const original = sentPayment(request, { coins });
    const malleated = hexToBytes(original.data.slice(2));
    const last = malleated.length - 1;
    malleated[last] = malleated[last]! ^ 0x80; // RFC 7748 ignores the top public-key bit.
    box.deliver(
        original,
        { data: `0x${bytesToHex(malleated)}` },
        sentPayment(request, { coins: [coin(2).fill(3, 32), coin(1)] }),
    );
    box.deliver(
        sentPayment(request, { coins: [coin(2), coin(3)] }),
        sentPayment(request, { coins: [coin(4), coin(4).fill(9, 32)] }),
        sentPayment(request, { coins: [] }),
        sentPayment(request, { coins: [coin(5)] }),
    );
    expect(onPayment.mock.calls.map(([payment]) => payment.coins)).toEqual([
        coins,
        [coin(2), coin(3)],
        [coin(5)],
    ]);
});

it("can receive a candidate again after reopening the sale", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const original = sentPayment(request);
    const onPayment = vi.fn();
    const onError = vi.fn();
    const first = subscribePayment(box.store, request, onPayment, { onError });
    box.deliver(original);
    first.unsubscribe();
    const second = subscribePayment(box.store, request, onPayment, { onError });
    box.deliver(original);
    second.unsubscribe();
    expect(onPayment).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
});

it("releases an eagerly interrupted host watch and preserves the reason", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const remove = vi.fn();
    const reason = { tag: "Unsupported" };
    box.store.subscribe.mockImplementationOnce((_, next) => {
        next({ statements: [sentPayment(request)] });
        return {
            unsubscribe: box.unsubscribe,
            onInterrupt(callback) {
                callback(reason);
                return remove;
            },
        };
    });
    const onPayment = vi.fn();
    const onError = vi.fn();
    const subscription = subscribePayment(box.store, request, onPayment, { onError });
    subscription.unsubscribe();
    expect(onPayment).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledExactlyOnceWith(reason);
    expect(box.unsubscribe).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
});

it("reports synchronous setup failures and closes a partially opened watch", () => {
    const request = createPaymentRequest(sample);
    const box = inbox();
    const openFailure = new Error("Host watch refused");
    const registrationFailure = new Error("Host watch was interrupted");
    box.store.subscribe.mockImplementationOnce(() => {
        throw openFailure;
    });
    box.store.subscribe.mockImplementationOnce(() => ({
        unsubscribe: box.unsubscribe,
        onInterrupt() {
            throw registrationFailure;
        },
    }));
    const onPayment = vi.fn();
    const onError = vi.fn();
    subscribePayment(box.store, request, onPayment, { onError }).unsubscribe();
    subscribePayment(box.store, request, onPayment, { onError }).unsubscribe();
    expect(onError.mock.calls).toEqual([[openFailure], [registrationFailure]]);
    expect(onPayment).not.toHaveBeenCalled();
    expect(box.unsubscribe).toHaveBeenCalledOnce();
});
