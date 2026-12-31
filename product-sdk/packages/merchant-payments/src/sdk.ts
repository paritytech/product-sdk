// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import {
    type Cheque,
    CoinPaymentException,
    type CoinPaymentStatus,
    type PurseId,
} from "@parity/product-sdk-coin-payment";
import { cents, encodeInvoice, paymentAmount } from "./invoice.js";
import {
    type Invoice,
    type MerchantPaymentEvent,
    MerchantPaymentException,
    type MerchantPaymentIntent,
    type MerchantPaymentIntentCreate,
    type MerchantPaymentInvoice,
    type MerchantPaymentInvoiceCreate,
    type MerchantPaymentReceipt,
    type MerchantPaymentRefundIntent,
    type MerchantPaymentRefundIntentCreate,
    type MerchantPaymentRefundStatusEvent,
    type MerchantPaymentScope,
    type MerchantPaymentStatusEvent,
    type MerchantPaymentsSdk,
    type MerchantPaymentsSdkOptions,
} from "./types.js";

interface Sale {
    intent: MerchantPaymentIntent;
    purseId: PurseId;
    invoice?: MerchantPaymentInvoice;
    /** Sealed host envelope only. Replaying the identical cheque rejoins the deposit. */
    depositing?: Cheque;
    receipt?: MerchantPaymentReceipt;
    events: MerchantPaymentStatusEvent[];
    refundId?: string;
}

interface Refund {
    refund: MerchantPaymentRefundIntent;
    events: MerchantPaymentRefundStatusEvent[];
}

interface Ledger {
    purses: Map<string, PurseId>;
    sales: Map<string, Sale>;
    refunds: Map<string, Refund>;
    requests: Map<string, { fingerprint: string; id: string }>;
}

const STORE_KEY = "merchant-payments:rfc17:v1";
const encoder = new TextEncoder();

function canonical(value: unknown): string {
    return JSON.stringify(value, (_, item) =>
        item && typeof item === "object" && !Array.isArray(item)
            ? Object.fromEntries(
                  Object.keys(item)
                      .sort()
                      .map((key) => [key, item[key]]),
              )
            : item,
    );
}

async function digest(value: string): Promise<string> {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stable bytes for the merchant's signer and verifier. Never include the signature itself. */
export function receiptPayload(receipt: MerchantPaymentReceipt): Uint8Array {
    const { signature: _, ...body } = receipt;
    return encoder.encode(canonical(body));
}

function merchantError(error: unknown): MerchantPaymentException {
    if (error instanceof MerchantPaymentException) return error;
    if (error instanceof CoinPaymentException) {
        switch (error.code) {
            case "userAgentCapabilityUnavailable":
                return new MerchantPaymentException(error.code);
            case "denied":
                return new MerchantPaymentException("permissionDenied");
            case "purseNotFound":
                return new MerchantPaymentException("purseUnavailable");
        }
    }
    return new MerchantPaymentException("internal");
}

function expiry(intent: MerchantPaymentIntent) {
    if (intent.fxQuote && intent.fxQuote.expiresAtMs <= Date.now()) return "fxQuoteExpired";
    if (intent.expiresAtMs !== undefined && intent.expiresAtMs <= Date.now())
        return "invoiceExpired";
}

function event(sale: Sale, change: MerchantPaymentEvent) {
    sale.events.push({
        intentId: sale.intent.intentId,
        sequence: sale.events.length + 1,
        event: change,
        status: { ...sale.intent.status },
        occurredAtMs: Date.now(),
    });
}

function refundEvent(record: Refund, status: MerchantPaymentRefundIntent["status"]) {
    record.refund.status = status;
    record.events.push({
        refundId: record.refund.refundId,
        sequence: record.events.length + 1,
        status,
        occurredAtMs: Date.now(),
    });
}

function matches(cheque: Cheque, invoice: MerchantPaymentInvoice) {
    return (
        cheque.amount === invoice.invoice.amount &&
        cheque.id.length === invoice.receivable.length &&
        cheque.id.every((byte, index) => byte === invoice.receivable[index])
    );
}

function settled(status: Exclude<CoinPaymentStatus, { kind: "clearing" }>, expected: number) {
    return (
        status.kind === "done" &&
        status.cleared === expected &&
        status.reference.root.length === 32 &&
        status.reference.root.some((byte) => byte !== 0)
    );
}

export function createMerchantPaymentsSdk(
    options: MerchantPaymentsSdkOptions,
): MerchantPaymentsSdk {
    return new Checkout(options);
}

class Checkout implements MerchantPaymentsSdk {
    private ledger?: Ledger;
    private tail = Promise.resolve();
    private readonly lifetime = new AbortController();
    private readonly streams = new Map<string, { unsubscribe(): void }>();
    private readonly observers = new Set<() => void>();
    private readonly queued = new Map<string, Cheque[]>();
    private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(private readonly options: MerchantPaymentsSdkOptions) {}

    close() {
        this.lifetime.abort();
        this.observers.clear();
        for (const sub of this.streams.values()) sub.unsubscribe();
        this.streams.clear();
        for (const timer of this.expiryTimers.values()) clearTimeout(timer);
        this.expiryTimers.clear();
        this.queued.clear();
    }

    private checkOpen() {
        if (this.lifetime.signal.aborted) throw new MerchantPaymentException("closed");
    }

    // Serialize idempotency checks, host callbacks and durable writes. No observer sees a
    // transition until its write succeeds. A failed write requires reopening the store.
    private run<T>(work: (ledger: Ledger) => T | Promise<T>): Promise<T> {
        const result = this.tail.then(async (): Promise<T> => {
            this.checkOpen();
            this.ledger ??= (await this.options.recordStore.get<Ledger>(STORE_KEY)) ?? {
                sales: new Map(),
                refunds: new Map(),
                requests: new Map(),
                purses: new Map(),
            };
            this.checkOpen();
            return work(this.ledger);
        });
        this.tail = result.then(
            () => undefined,
            () => undefined,
        );
        return result.catch((error) => {
            throw merchantError(error);
        });
    }

    private async save() {
        this.checkOpen();
        try {
            await this.options.recordStore.set(STORE_KEY, this.ledger);
        } catch (error) {
            this.close();
            throw error;
        }
        this.checkOpen();
        for (const notify of this.observers) notify();
    }

    private request(ledger: Ledger, kind: string, input: { idempotencyKey: string }) {
        if (!input.idempotencyKey.trim())
            throw new MerchantPaymentException("invalidIdempotencyKey");
        const key = `${kind}:${input.idempotencyKey}`;
        const fingerprint = canonical(input);
        const prior = ledger.requests.get(key);
        if (prior && prior.fingerprint !== fingerprint)
            throw new MerchantPaymentException("idempotencyConflict");
        return {
            prior: prior?.id,
            remember: (id: string) => ledger.requests.set(key, { fingerprint, id }),
        };
    }

    createIntent(input: MerchantPaymentIntentCreate) {
        const request = structuredClone(input);
        return this.run(async (ledger) => {
            const { prior, remember } = this.request(ledger, "sale", request);
            if (prior) return { intent: structuredClone(this.sale(ledger, prior).intent) };
            const now = Date.now();
            const amount = paymentAmount(request, now);
            const scope = canonical(request.scope);
            let purseId = ledger.purses.get(scope);
            if (purseId === undefined) {
                purseId = await this.options.coinpayment.createPurse(
                    `${request.scope.merchantId}/${request.scope.scopeId}`,
                );
                ledger.purses.set(scope, purseId);
            }
            const intent: MerchantPaymentIntent = {
                intentId: crypto.randomUUID(),
                scope: request.scope,
                context: request.context,
                saleAmount: request.saleAmount,
                paymentAmount: amount,
                paymentAsset: request.paymentAsset,
                fxQuote: request.fxQuote,
                createdAtMs: now,
                createdBy: structuredClone(this.options.actor),
                expiresAtMs: request.expiresAtMs,
                status: { invoice: "none", payment: "created", receipt: "none", refund: "none" },
            };
            const sale: Sale = { intent, purseId, events: [] };
            ledger.sales.set(intent.intentId, sale);
            remember(intent.intentId);
            event(sale, { kind: "payment", status: "created" });
            intent.status.payment = "quoted";
            event(sale, { kind: "payment", status: "quoted" });
            await this.save();
            return { intent: structuredClone(intent) };
        });
    }

    getIntent({ intentId }: { intentId: string }) {
        return this.run((ledger) => structuredClone(this.sale(ledger, intentId).intent));
    }

    getReceipt({ intentId }: { intentId: string }) {
        return this.run((ledger) => ({
            receipt: structuredClone(this.sale(ledger, intentId).receipt),
        }));
    }

    getPurseStatus({ scope }: { scope: MerchantPaymentScope }) {
        return this.run(async (ledger) => {
            const purseId = ledger.purses.get(canonical(scope));
            if (purseId === undefined) throw new MerchantPaymentException("purseUnavailable");
            const { balance } = await this.options.coinpayment.queryPurse(purseId);
            this.checkOpen();
            return { scope, purseId, balance };
        });
    }

    private sale(ledger: Ledger, id: string): Sale {
        const sale = ledger.sales.get(id);
        if (!sale) throw new MerchantPaymentException("intentNotFound");
        return sale;
    }

    createInvoice(input: MerchantPaymentInvoiceCreate) {
        const request = { ...input };
        return this.run(async (ledger) => {
            const { prior, remember } = this.request(ledger, "invoice", request);
            const sale = this.sale(ledger, request.intentId);
            const { intent } = sale;
            if (prior && sale.invoice) {
                await this.receive(sale);
                if (sale.intent.status.invoice === "expired")
                    throw new MerchantPaymentException("invoiceExpired");
                return { invoice: structuredClone(sale.invoice) };
            }
            if (sale.invoice) throw new MerchantPaymentException("invoiceAlreadyExists");
            if (intent.status.payment !== "quoted")
                throw new MerchantPaymentException("intentAlreadyTerminal");
            const expired = expiry(intent);
            if (expired) {
                await this.expire(sale);
                throw new MerchantPaymentException(expired);
            }
            const link = this.options.payerUrl ? new URL(this.options.payerUrl) : undefined;
            if (request.channel === "deepLink" && !link)
                throw new MerchantPaymentException("unsupportedChannel");
            const receivable = await this.options.coinpayment.createReceivable(sale.purseId);
            const invoice: Invoice = {
                version: 1,
                to: receivable,
                amount: cents(intent.paymentAmount),
            };
            const qrPayload = encodeInvoice(invoice);
            link?.searchParams.set("invoice", qrPayload);
            const expiresAtMs = Math.min(
                intent.expiresAtMs ?? Number.POSITIVE_INFINITY,
                intent.fxQuote?.expiresAtMs ?? Number.POSITIVE_INFINITY,
            );
            sale.invoice = {
                invoiceId: crypto.randomUUID(),
                intentId: request.intentId,
                receivable,
                channel: request.channel,
                invoice,
                qrPayload,
                deepLink: link?.href,
                invoiceHash: await digest(qrPayload),
                expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : undefined,
            };
            remember(sale.invoice.invoiceId);
            intent.status.payment = "pending";
            event(sale, { kind: "payment", status: "pending" });
            await this.save();
            await this.receive(sale);
            if (intent.status.invoice === "expired")
                throw new MerchantPaymentException("invoiceExpired");
            return { invoice: structuredClone(sale.invoice) };
        });
    }

    resume() {
        return this.run(async (ledger) => {
            for (const sale of ledger.sales.values()) {
                if (sale.intent.status.payment !== "pending") continue;
                try {
                    await this.receive(sale);
                } catch (error) {
                    this.checkOpen();
                    this.options.onError(merchantError(error), sale.intent.intentId);
                }
            }
        });
    }

    private async receive(sale: Sale) {
        const id = sale.intent.intentId;
        if (sale.intent.status.payment !== "pending" || !sale.invoice) return;
        if (sale.depositing) {
            if (!this.streams.has(id)) this.follow(sale);
            return;
        }
        if (expiry(sale.intent)) return this.expire(sale);
        const key = `listen:${id}`;
        if (this.streams.has(key)) return;
        const sub = await this.options.coinpayment.listenForPayment(
            sale.invoice.receivable,
            (cheque) =>
                this.background(id, async () => {
                    if (
                        this.streams.get(key) !== sub ||
                        !sale.invoice ||
                        !matches(cheque, sale.invoice)
                    )
                        return;
                    if (sale.depositing) {
                        const pending = this.queued.get(id) ?? [];
                        if (
                            !sameEnvelope(sale.depositing, cheque) &&
                            !pending.some((other) => sameEnvelope(other, cheque))
                        ) {
                            pending.push(cheque);
                            this.queued.set(id, pending);
                        }
                        return;
                    }
                    await this.deposit(sale, cheque);
                }),
            (error) =>
                this.background(id, () => {
                    if (this.streams.get(key) !== sub) return;
                    this.stop(key);
                    throw error;
                }),
            this.lifetime.signal,
        );
        if (this.lifetime.signal.aborted) {
            sub.unsubscribe();
            this.checkOpen();
        }
        this.streams.set(key, sub);
        if (expiry(sale.intent)) return this.expire(sale);
        this.scheduleExpiry(sale);
        if (sale.intent.status.invoice !== "ready") {
            sale.intent.status.invoice = "ready";
            event(sale, { kind: "invoice", status: "ready" });
            await this.save();
        }
    }

    private scheduleExpiry(sale: Sale) {
        const until = sale.invoice?.expiresAtMs;
        if (until === undefined) return;
        const id = sale.intent.intentId;
        clearTimeout(this.expiryTimers.get(id));
        this.expiryTimers.set(
            id,
            setTimeout(
                () =>
                    this.background(id, async () => {
                        if (sale.depositing || sale.intent.status.payment !== "pending") return;
                        if (expiry(sale.intent)) await this.expire(sale);
                        else this.scheduleExpiry(sale);
                    }),
                Math.min(until - Date.now(), 0x7fffffff),
            ),
        );
    }

    private async expire(sale: Sale) {
        this.stopReceiving(sale.intent.intentId);
        sale.intent.status.payment = "expired";
        sale.intent.status.invoice = "expired";
        event(sale, { kind: "invoice", status: "expired" });
        event(sale, { kind: "payment", status: "expired" });
        await this.save();
    }

    private async deposit(sale: Sale, cheque: Cheque) {
        if (expiry(sale.intent)) return this.expire(sale);
        sale.depositing = cheque;
        await this.save();
        this.follow(sale);
    }

    private stop(key: string) {
        const sub = this.streams.get(key);
        this.streams.delete(key);
        sub?.unsubscribe();
    }

    private stopReceiving(id: string) {
        this.stop(`listen:${id}`);
        this.queued.delete(id);
        clearTimeout(this.expiryTimers.get(id));
        this.expiryTimers.delete(id);
    }

    private background(id: string, work: () => void | Promise<void>) {
        void this.run(work).catch((error: MerchantPaymentException) => {
            if (error.code !== "closed") this.options.onError(error, id);
        });
    }

    private follow(sale: Sale, refund?: Refund) {
        const id = sale.intent.intentId;
        const key = refund?.refund.refundId ?? id;
        const onStatus = (status: CoinPaymentStatus) =>
            this.background(id, async () => {
                if (this.streams.get(key) !== sub) return;
                if (status.kind === "clearing") {
                    if (!refund) this.stopReceiving(id);
                    return;
                }
                this.stop(key);
                if (refund) this.finishRefund(sale, refund, status);
                else await this.finishDeposit(sale, status);
                await this.save();
            });
        const onError = (error: CoinPaymentException) =>
            this.background(id, async () => {
                if (this.streams.get(key) !== sub) return;
                this.stop(key);
                if (!refund && error.code === "badCoins") {
                    // A refused envelope has no deposit. Do not let it displace the next payer.
                    sale.depositing = undefined;
                    const next = this.queued.get(id)?.shift();
                    if (next) return this.deposit(sale, next);
                    await this.save();
                    return this.receive(sale);
                }
                throw error;
            });
        const sub = refund
            ? this.options.coinpayment.refund(sale.invoice!.receivable, onStatus, onError)
            : this.options.coinpayment.deposit(sale.depositing!, onStatus, onError);
        this.streams.set(key, sub);
    }

    private async finishDeposit(
        sale: Sale,
        status: Exclude<CoinPaymentStatus, { kind: "clearing" }>,
    ) {
        const { intent } = sale;
        const invoice = sale.invoice!;
        this.stopReceiving(intent.intentId);
        intent.cleared = status.cleared;
        intent.clearingRoot = status.reference.root;
        if (!settled(status, invoice.invoice.amount)) {
            sale.depositing = undefined;
            intent.status.payment = "failed";
            intent.status.error = status.kind === "failed" ? status.error : "clearingMismatch";
            event(sale, { kind: "payment", status: "failed" });
            return;
        }
        const receipt: MerchantPaymentReceipt = {
            id: crypto.randomUUID(),
            merchantDisplayName: this.options.merchantDisplayName ?? intent.scope.merchantId,
            scope: intent.scope,
            saleAmount: intent.saleAmount,
            paymentAmount: intent.paymentAmount,
            paymentAsset: intent.paymentAsset,
            fxQuote: intent.fxQuote,
            displayReference: intent.context.displayReference,
            acceptedAtMs: Date.now(),
            refundReference: intent.intentId,
            invoiceHash: invoice.invoiceHash,
            paymentEvidenceHash: await digest(
                canonical([invoice.invoiceHash, status.cleared, Array.from(status.reference.root)]),
            ),
        };
        sale.depositing = undefined;
        sale.receipt = receipt;
        intent.status.payment = "paid";
        intent.receiptId = receipt.id;
        event(sale, { kind: "payment", status: "paid" });
        intent.status.receipt = "issued";
        event(sale, { kind: "receipt", status: "issued" });
        if (this.options.signReceipt) {
            await this.save();
            const signature = await this.options.signReceipt(receiptPayload(receipt));
            if (!signature.length) throw new MerchantPaymentException("receiptUnavailable");
            receipt.signature = signature;
            intent.status.receipt = "signed";
            event(sale, { kind: "receipt", status: "signed" });
        }
    }

    createRefundIntent(input: MerchantPaymentRefundIntentCreate) {
        const request = structuredClone(input);
        return this.run(async (ledger) => {
            const { prior, remember } = this.request(ledger, "refund", request);
            const sale = this.sale(ledger, request.originalIntentId);
            if (prior) {
                const record = ledger.refunds.get(prior)!;
                if (record.refund.status === "pending" && !this.streams.has(prior))
                    this.follow(sale, record);
                return { refund: structuredClone(record.refund) };
            }
            if (
                sale.intent.status.payment !== "paid" ||
                !sale.invoice ||
                request.executionBasis !== "originalPaymentReversal" ||
                sale.refundId
            ) {
                throw new MerchantPaymentException("refundNotAllowed");
            }
            const original = sale.intent.saleAmount;
            if (request.refundAmount.currency !== original.currency)
                throw new MerchantPaymentException("unsupportedSaleCurrency");
            const amount = cents(request.refundAmount);
            const sold = cents(original);
            if (amount > sold) throw new MerchantPaymentException("refundAmountExceedsOriginal");
            if (amount !== sold) throw new MerchantPaymentException("partialRefundUnsupported");
            const refund: MerchantPaymentRefundIntent = {
                refundId: crypto.randomUUID(),
                originalIntentId: request.originalIntentId,
                refundAmount: request.refundAmount,
                executionBasis: request.executionBasis,
                executionAsset: sale.intent.paymentAsset,
                status: "created",
                createdBy: structuredClone(this.options.actor),
                createdAtMs: Date.now(),
            };
            const record: Refund = { refund, events: [] };
            ledger.refunds.set(refund.refundId, record);
            sale.refundId = refund.refundId;
            remember(refund.refundId);
            refundEvent(record, "created");
            refundEvent(record, "pending");
            sale.intent.status.refund = "pending";
            event(sale, { kind: "refund", status: "pending" });
            await this.save();
            this.follow(sale, record);
            return { refund: structuredClone(refund) };
        });
    }

    private finishRefund(
        sale: Sale,
        record: Refund,
        status: Exclude<CoinPaymentStatus, { kind: "clearing" }>,
    ) {
        const { refund } = record;
        refund.cleared = status.cleared;
        refund.clearingRoot = status.reference.root;
        if (settled(status, sale.invoice!.invoice.amount)) {
            refund.paidAtMs = Date.now();
            refundEvent(record, "paid");
            sale.intent.status.refund = "refunded";
        } else {
            refund.error = status.kind === "failed" ? status.error : "clearingMismatch";
            refundEvent(record, "failed");
            sale.intent.status.refund = "failed";
            // Only an explicit failure with no value returned permits a new attempt.
            if (status.kind === "failed" && status.cleared === 0) sale.refundId = undefined;
        }
        event(sale, { kind: "refund", status: sale.intent.status.refund });
    }

    subscribeIntentStatus(
        { intentId, fromSequence }: { intentId: string; fromSequence?: number },
        callback: (item: MerchantPaymentStatusEvent) => void,
        onError?: (error: MerchantPaymentException) => void,
    ) {
        return this.observe(
            (ledger) => ledger.sales.get(intentId)?.events,
            fromSequence,
            callback,
            onError,
        );
    }

    getRefund({ refundId }: { refundId: string }) {
        return this.run((ledger) => {
            const record = ledger.refunds.get(refundId);
            if (!record) throw new MerchantPaymentException("intentNotFound");
            return structuredClone(record.refund);
        });
    }

    subscribeRefundStatus(
        { refundId, fromSequence }: { refundId: string; fromSequence?: number },
        callback: (item: MerchantPaymentRefundStatusEvent) => void,
        onError?: (error: MerchantPaymentException) => void,
    ) {
        return this.observe(
            (ledger) => ledger.refunds.get(refundId)?.events,
            fromSequence,
            callback,
            onError,
        );
    }

    private observe<T>(
        events: (ledger: Ledger) => T[] | undefined,
        from: number | undefined,
        callback: (item: T) => void,
        onError?: (error: MerchantPaymentException) => void,
    ) {
        let active = true;
        let index = Math.max(0, (from ?? 1) - 1);
        const notify = () => {
            const items = events(this.ledger!);
            if (!items) throw new MerchantPaymentException("intentNotFound");
            while (index < items.length) {
                const item = items[index++];
                queueMicrotask(() => {
                    if (active && !this.lifetime.signal.aborted) callback(structuredClone(item));
                });
            }
        };
        void this.run(() => {
            if (!active) return;
            if (!Number.isSafeInteger(index)) throw new MerchantPaymentException("invalidRequest");
            notify();
            this.observers.add(notify);
        }).catch((error) => {
            if (active) onError?.(error);
        });
        return () => {
            active = false;
            this.observers.delete(notify);
        };
    }
}

function sameEnvelope(left: Cheque, right: Cheque) {
    return (
        left.encryptedSecrets.length === right.encryptedSecrets.length &&
        left.encryptedSecrets.every((byte, i) => byte === right.encryptedSecrets[i])
    );
}
