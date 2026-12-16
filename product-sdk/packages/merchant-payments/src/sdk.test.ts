// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import {
    type Cheque,
    CoinPaymentException,
    type CoinPaymentStatus,
} from "@parity/product-sdk-coin-payment";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
    createMerchantPaymentsSdk,
    MemoryMerchantPaymentRecordStore,
    type MerchantPaymentIntentCreate,
    type MerchantPaymentsSdkOptions,
    receiptPayload,
} from "./index.js";

const scope = { merchantId: "coffee", productId: "terminal.dot", scopeId: "bar" };
const order: MerchantPaymentIntentCreate = {
    scope,
    saleAmount: { currency: "USD", value: "4.50" },
    paymentAsset: "dotUSD",
    context: { appKind: "terminal", displayReference: "Table 1" },
    idempotencyKey: "sale",
};
const receivable = Uint8Array.from({ length: 32 }, (_, index) => index);
const cheque: Cheque = { id: receivable, amount: 450, encryptedSecrets: new Uint8Array([1, 2]) };
const reference = {
    root: new Uint8Array(32).fill(5),
    leaves: [[new Uint8Array(32).fill(7), new Uint8Array(32).fill(8)] as [Uint8Array, Uint8Array]],
};
const done = { kind: "done", cleared: 450, reference } as const;
const clearing = { kind: "clearing", cleared: 450, clearing: 0 } as const;
const failure = { kind: "failed", error: "snipedCoins", cleared: 100, reference } as const;
const refundRequest = (originalIntentId: string) => ({
    originalIntentId,
    refundAmount: order.saleAmount,
    executionBasis: "originalPaymentReversal" as const,
    idempotencyKey: "refund",
});

function fixture(options: Partial<MerchantPaymentsSdkOptions> = {}) {
    const stop = vi.fn();
    const subscription = () => ({ unsubscribe: vi.fn() });
    const host = {
        createPurse: vi.fn(async () => 0),
        queryPurse: vi.fn(async () => ({
            name: "bar",
            balance: 300,
            created: 42n,
            creator: "terminal.dot",
        })),
        createReceivable: vi.fn(async () => receivable),
        listenForPayment: vi.fn<MerchantPaymentsSdkOptions["coinpayment"]["listenForPayment"]>(
            async () => ({
                channel: { kind: "standard" as const, sssTopic: new Uint8Array(32) },
                unsubscribe: stop,
            }),
        ),
        deposit: vi.fn<MerchantPaymentsSdkOptions["coinpayment"]["deposit"]>(subscription),
        refund: vi.fn<MerchantPaymentsSdkOptions["coinpayment"]["refund"]>(subscription),
    };
    const onError = vi.fn();
    const recordStore = new MemoryMerchantPaymentRecordStore();
    const open = () =>
        createMerchantPaymentsSdk({
            coinpayment: host,
            actor: { principalId: "merchant" },
            recordStore,
            onError,
            ...options,
        });
    const sdk = open();
    const send = (candidate = cheque) => host.listenForPayment.mock.calls.at(-1)![1](candidate);
    async function start(request = order) {
        const { intent } = await sdk.createIntent(request);
        const key = { intentId: intent.intentId };
        const invoiceRequest = { ...key, channel: "embeddedQr" as const, idempotencyKey: "qr" };
        const { invoice } = await sdk.createInvoice(invoiceRequest);
        return { key, invoice, invoiceRequest };
    }
    async function pay(status: CoinPaymentStatus = done) {
        const { key } = await start();
        send();
        await sdk.getIntent(key);
        host.deposit.mock.calls[0][1](status);
        await sdk.getIntent(key);
        return key;
    }
    return { host, onError, open, sdk, send, start, pay, stop, recordStore };
}

afterEach(() => vi.useRealTimers());

describe("RFC-17 checkout", () => {
    test("uses the version 1 SCALE invoice and passes the same payload to a payer product", async () => {
        const { start, sdk, host } = fixture({ payerUrl: "https://pay.example/order?shop=1" });
        const { invoice, invoiceRequest } = await start();
        const raw = atob(
            invoice.qrPayload
                .slice("coinage-invoice:".length)
                .replaceAll("-", "+")
                .replaceAll("_", "/"),
        );
        expect(invoice.qrPayload).toMatch(/^coinage-invoice:[a-zA-Z0-9_-]{50}$/);
        expect(Array.from(raw, (byte) => byte.charCodeAt(0))).toEqual([
            1,
            ...receivable,
            194,
            1,
            0,
            0,
        ]);
        expect(new URL(invoice.deepLink!).searchParams.get("invoice")).toBe(invoice.qrPayload);
        expect((await sdk.createInvoice(invoiceRequest)).invoice).toEqual(invoice);
        expect(host.createReceivable).toHaveBeenCalledOnce();
        expect(host.listenForPayment).toHaveBeenCalledOnce();
        await expect(
            sdk.createInvoice({ ...invoiceRequest, channel: "deepLink" }),
        ).rejects.toMatchObject({ code: "idempotencyConflict" });
        await expect(
            sdk.createInvoice({ ...invoiceRequest, idempotencyKey: "new" }),
        ).rejects.toMatchObject({ code: "invoiceAlreadyExists" });
    });

    test("cannot publish an invoice without a working listener; retry uses the same receivable", async () => {
        const { sdk, host } = fixture();
        host.listenForPayment.mockRejectedValueOnce(
            new CoinPaymentException("userAgentCapabilityUnavailable"),
        );
        const { intent } = await sdk.createIntent(order);
        const request = {
            intentId: intent.intentId,
            channel: "embeddedQr" as const,
            idempotencyKey: "qr",
        };
        await expect(sdk.createInvoice(request)).rejects.toMatchObject({
            code: "userAgentCapabilityUnavailable",
        });
        expect((await sdk.getIntent(request)).status.invoice).toBe("none");
        expect((await sdk.createInvoice(request)).invoice.receivable).toEqual(receivable);
        expect(host.createReceivable).toHaveBeenCalledOnce();
    });

    test("ignores mismatched envelopes, joins duplicates, and keeps the next payer after BadCoins", async () => {
        const { sdk, host, start, send, stop } = fixture();
        const { key } = await start();
        send({ ...cheque, amount: 451 });
        send({ ...cheque, id: new Uint8Array(32) });
        send();
        send(structuredClone(cheque));
        const valid = { ...cheque, encryptedSecrets: new Uint8Array([3]) };
        send(valid);
        await sdk.getIntent(key);
        expect(host.deposit).toHaveBeenCalledOnce();
        host.deposit.mock.calls[0][2](new CoinPaymentException("badCoins"));
        await sdk.getIntent(key);
        expect(host.deposit.mock.calls[1][0]).toEqual(valid);
        host.deposit.mock.calls[1][1](clearing);
        expect((await sdk.getReceipt(key)).receipt).toBeUndefined();
        expect(stop).toHaveBeenCalledOnce();
        host.deposit.mock.calls[1][1](done);
        host.deposit.mock.calls[1][1](failure);
        const intent = await sdk.getIntent(key);
        expect(intent.status).toMatchObject({ payment: "paid", receipt: "issued" });
        expect(intent.clearingRoot).toEqual(reference.root);
        const { receipt } = await sdk.getReceipt(key);
        expect(receipt?.paymentEvidenceHash).toMatch(/^[0-9a-f]{64}$/);
        expect(receipt).not.toHaveProperty("signature");
        expect(receipt).not.toHaveProperty("clearingReference");
        expect(receipt).not.toHaveProperty("clearingRoot");
    });

    test.each([
        failure,
        { ...done, cleared: 449 },
        { ...done, cleared: 451 },
        { ...done, reference: { root: new Uint8Array(32), leaves: [] } },
    ])(
        "does not issue a receipt for a failed, inexact or unproven deposit (%#)",
        async (status) => {
            const { sdk, pay } = fixture();
            const key = await pay(status);
            expect((await sdk.getIntent(key)).status.payment).toBe("failed");
            expect((await sdk.getReceipt(key)).receipt).toBeUndefined();
            await expect(sdk.createRefundIntent(refundRequest(key.intentId))).rejects.toMatchObject(
                { code: "refundNotAllowed" },
            );
        },
    );

    test("persists exact clearing before signing and signs only the canonical customer fields", async () => {
        const signature = new Uint8Array([5, 6]);
        const signReceipt = vi.fn(async (_payload: Uint8Array) => signature);
        const { sdk, pay, open } = fixture({ signReceipt });
        const key = await pay();
        sdk.close();
        const reloaded = open();
        const { receipt } = await reloaded.getReceipt(key);
        expect(receipt?.signature).toEqual(signature);
        expect(signReceipt.mock.calls[0][0]).toEqual(receiptPayload(receipt!));
        expect((await reloaded.getIntent(key)).status.receipt).toBe("signed");
    });

    test("resumes the original deposit after restart, ignoring stale host callbacks", async () => {
        const { sdk, host, send, start, open } = fixture();
        const { key } = await start();
        send();
        await sdk.getIntent(key);
        sdk.close();
        host.deposit.mock.calls[0][1](failure);
        const reloaded = open();
        await reloaded.resume();
        await reloaded.resume();
        expect(host.deposit).toHaveBeenCalledTimes(2);
        expect(host.deposit.mock.calls[1][0]).toEqual(cheque);
        host.deposit.mock.calls[1][1](done);
        expect((await reloaded.getIntent(key)).status.payment).toBe("paid");
        reloaded.close();
        await open().resume();
        expect(host.deposit).toHaveBeenCalledTimes(2);
    });

    test("serializes concurrent retries, does not create a purse on read, and rejects key reuse", async () => {
        const { sdk, host } = fixture();
        await expect(sdk.getPurseStatus({ scope })).rejects.toMatchObject({
            code: "purseUnavailable",
        });
        expect(host.createPurse).not.toHaveBeenCalled();
        const [first, second] = await Promise.all([
            sdk.createIntent(order),
            sdk.createIntent(order),
        ]);
        expect(first.intent.intentId).toBe(second.intent.intentId);
        expect(host.createPurse).toHaveBeenCalledOnce();
        await expect(sdk.getPurseStatus({ scope })).resolves.toEqual({
            scope,
            purseId: 0,
            balance: 300,
        });
        await expect(
            sdk.createIntent({ ...order, saleAmount: { currency: "USD", value: "4.51" } }),
        ).rejects.toMatchObject({ code: "idempotencyConflict" });
    });

    test("replays ordered durable events and honors immediate unsubscribe and errors", async () => {
        const { sdk, start, send, host } = fixture();
        const { key } = await start();
        const events: number[] = [];
        const dropped = vi.fn();
        const error = vi.fn();
        sdk.subscribeIntentStatus(key, dropped)();
        sdk.subscribeIntentStatus({ intentId: "absent" }, dropped, error);
        sdk.subscribeIntentStatus({ ...key, fromSequence: 3 }, (item) =>
            events.push(item.sequence),
        );
        send();
        await sdk.getIntent(key);
        host.deposit.mock.calls[0][1](done);
        await sdk.getIntent(key);
        expect(dropped).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: "intentNotFound" }));
        expect(events).toEqual([3, 4, 5, 6]);
    });

    test("rejects invented quotes and locks an exact rate with an expiry", async () => {
        vi.useFakeTimers();
        const { sdk, start, host } = fixture();
        const eur = {
            ...order,
            pricingMode: "eurQuote" as const,
            saleAmount: { currency: "EUR" as const, value: "4.05" },
        };
        await expect(sdk.createIntent(eur)).rejects.toMatchObject({ code: "fxQuoteUnavailable" });
        const { invoice, key } = await start({
            ...eur,
            fxQuote: {
                source: "till",
                rateNumerator: "110",
                rateDenominator: "100",
                quotedAtMs: Date.now(),
                expiresAtMs: Date.now() + 100,
                roundingMode: "halfUp",
            },
        });
        expect(invoice.invoice.amount).toBe(446);
        await vi.advanceTimersByTimeAsync(100);
        expect((await sdk.getIntent(key)).status.payment).toBe("expired");
        expect(host.deposit).not.toHaveBeenCalled();
    });

    test.each(["0", "4.501", "42949672.96", "1e2"])(
        "refuses invalid u32 cents: %s",
        async (value) => {
            const { sdk, host } = fixture();
            await expect(
                sdk.createIntent({ ...order, saleAmount: { value, currency: "USD" } }),
            ).rejects.toMatchObject({ code: "invalidAmount" });
            expect(host.createPurse).not.toHaveBeenCalled();
        },
    );
});

describe("full original-payment reversals", () => {
    test("rejects partial amounts and ledger credits before spending or issuing a refund", async () => {
        const { sdk, host, pay } = fixture();
        const key = await pay();
        const request = refundRequest(key.intentId);
        await expect(
            sdk.createRefundIntent({
                ...request,
                refundAmount: { currency: "USD", value: "2.00" },
            }),
        ).rejects.toMatchObject({ code: "partialRefundUnsupported" });
        await expect(
            sdk.createRefundIntent({
                ...request,
                refundAmount: { currency: "USD", value: "5.00" },
            }),
        ).rejects.toMatchObject({ code: "refundAmountExceedsOriginal" });
        await expect(
            // @ts-expect-error A caller running the old API must not get a ledger-only credit.
            sdk.createRefundIntent({ ...request, executionBasis: "merchantLedgerCredit" }),
        ).rejects.toMatchObject({ code: "refundNotAllowed" });
        expect(host.refund).not.toHaveBeenCalled();
        expect((await sdk.getIntent(key)).status.refund).toBe("none");
    });

    test("records pending before calling the host, awaits the original amount, and deduplicates across restarts", async () => {
        const { sdk, host, pay, open } = fixture();
        const key = await pay();
        const request = refundRequest(key.intentId);
        const [first, second] = await Promise.all([
            sdk.createRefundIntent(request),
            sdk.createRefundIntent(request),
        ]);
        expect(first).toEqual(second);
        expect(host.refund).toHaveBeenCalledOnce();
        expect(host.refund.mock.calls[0][0]).toEqual(receivable);
        host.refund.mock.calls[0][1](clearing);
        expect((await sdk.getIntent(key)).status.refund).toBe("pending");
        await expect(
            sdk.createRefundIntent({ ...request, idempotencyKey: "another" }),
        ).rejects.toMatchObject({ code: "refundNotAllowed" });
        sdk.close();
        const next = open();
        await next.resume();
        expect(host.refund).toHaveBeenCalledOnce();
        expect((await next.createRefundIntent(request)).refund.refundId).toBe(
            first.refund.refundId,
        );
        host.refund.mock.calls[1][1](done);
        const paid = await next.createRefundIntent(request);
        expect(paid.refund).toMatchObject({
            status: "paid",
            cleared: 450,
            clearingRoot: reference.root,
        });
        expect((await next.getIntent(key)).status).toMatchObject({
            payment: "paid",
            refund: "refunded",
        });
        expect(host.refund).toHaveBeenCalledTimes(2);
        const statuses: string[] = [];
        next.subscribeRefundStatus(first.refund, (item) => statuses.push(item.status));
        await next.getRefund(first.refund);
        expect(statuses).toEqual(["created", "pending", "paid"]);
    });

    test.each([failure, { ...done, cleared: 0 }, { ...done, cleared: 449 }])(
        "never reports a successful refund on ambiguous or failed clearing (%#)",
        async (status) => {
            const { sdk, host, pay } = fixture();
            const key = await pay();
            const request = refundRequest(key.intentId);
            const { refund } = await sdk.createRefundIntent(request);
            host.refund.mock.calls[0][1](status);
            expect((await sdk.getRefund(refund)).status).toBe("failed");
            expect((await sdk.getIntent(key)).status.refund).toBe("failed");
            expect((await sdk.createRefundIntent(request)).refund.status).toBe("failed");
            expect(host.refund).toHaveBeenCalledOnce();
        },
    );

    test("rejoins an interrupted refund only on explicit retry and accepts synchronous finality", async () => {
        const { sdk, host, pay, onError } = fixture();
        const key = await pay();
        const request = refundRequest(key.intentId);
        const { refund } = await sdk.createRefundIntent(request);
        host.refund.mock.calls[0][2](new CoinPaymentException("internal"));
        await sdk.resume();
        expect(onError).toHaveBeenCalledWith(
            expect.objectContaining({ code: "internal" }),
            key.intentId,
        );
        expect(host.refund).toHaveBeenCalledOnce();
        expect((await sdk.getRefund(refund)).status).toBe("pending");
        host.refund.mockImplementationOnce((_, onStatus) => {
            onStatus(done);
            return { unsubscribe: vi.fn() };
        });
        await sdk.createRefundIntent(request);
        expect((await sdk.getRefund(refund)).status).toBe("paid");
    });

    test("does not submit a refund if the durable write failed", async () => {
        const { sdk, host, pay, recordStore } = fixture();
        const key = await pay();
        vi.spyOn(recordStore, "set").mockRejectedValueOnce(new Error("disk full"));
        await expect(sdk.createRefundIntent(refundRequest(key.intentId))).rejects.toMatchObject({
            code: "internal",
        });
        expect(host.refund).not.toHaveBeenCalled();
        await expect(sdk.getIntent(key)).rejects.toMatchObject({ code: "closed" });
    });
});
