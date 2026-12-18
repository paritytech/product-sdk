// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import {
    type FxQuote,
    type Invoice,
    MerchantPaymentException,
    type MerchantPaymentIntentCreate,
    type MoneyAmount,
} from "./types.js";

const MAX_CENTS = 0xffffffff;

export function cents({ value }: MoneyAmount): number {
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new MerchantPaymentException("invalidAmount");
    const [units, fraction = ""] = value.split(".");
    const amount = Number(units) * 100 + Number(fraction.padEnd(2, "0"));
    if (amount <= 0 || amount > MAX_CENTS) throw new MerchantPaymentException("invalidAmount");
    return amount;
}

export function paymentAmount(request: MerchantPaymentIntentCreate, now: number): MoneyAmount {
    if (request.paymentAsset !== "dotUSD")
        throw new MerchantPaymentException("unsupportedPaymentAsset");
    const amount = cents(request.saleAmount);
    if (request.expiresAtMs !== undefined && !Number.isSafeInteger(request.expiresAtMs)) {
        throw new MerchantPaymentException("invalidRequest");
    }
    if (request.expiresAtMs !== undefined && request.expiresAtMs <= now) {
        throw new MerchantPaymentException("invoiceExpired");
    }
    if (
        request.saleAmount.currency === "USD" &&
        (request.pricingMode ?? "dotUSD") === "dotUSD" &&
        !request.fxQuote
    ) {
        return request.saleAmount;
    }
    if (request.saleAmount.currency !== "EUR" || request.pricingMode !== "eurQuote") {
        throw new MerchantPaymentException("unsupportedSaleCurrency");
    }
    return convert(amount, request.fxQuote, now);
}

function convert(amount: number, quote: FxQuote | undefined, now: number): MoneyAmount {
    if (
        !quote ||
        !quote.source ||
        !/^[1-9]\d*$/.test(quote.rateNumerator) ||
        !/^[1-9]\d*$/.test(quote.rateDenominator) ||
        !Number.isSafeInteger(quote.quotedAtMs) ||
        !Number.isSafeInteger(quote.expiresAtMs) ||
        quote.quotedAtMs > now ||
        !["floor", "ceil", "halfUp"].includes(quote.roundingMode)
    ) {
        throw new MerchantPaymentException("fxQuoteUnavailable");
    }
    if (quote.expiresAtMs <= now) throw new MerchantPaymentException("fxQuoteExpired");
    const denominator = BigInt(quote.rateDenominator);
    const offset =
        quote.roundingMode === "floor"
            ? 0n
            : quote.roundingMode === "ceil"
              ? denominator - 1n
              : denominator / 2n;
    const usd = (BigInt(amount) * BigInt(quote.rateNumerator) + offset) / denominator;
    if (usd <= 0n || usd > MAX_CENTS) throw new MerchantPaymentException("invalidAmount");
    return { currency: "USD", value: `${usd / 100n}.${String(usd % 100n).padStart(2, "0")}` };
}

/** N3: SCALE (version: u8, to: [u8; 32], amount: u32), unpadded base64url. */
export function encodeInvoice(invoice: Invoice): string {
    if (invoice.to.length !== 32) throw new MerchantPaymentException("invalidRequest");
    const bytes = new Uint8Array(37);
    bytes[0] = invoice.version;
    bytes.set(invoice.to, 1);
    new DataView(bytes.buffer).setUint32(33, invoice.amount, true);
    const encoded = btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
    return `coinage-invoice:${encoded}`;
}
