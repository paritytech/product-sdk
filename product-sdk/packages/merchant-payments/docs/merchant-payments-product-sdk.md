# Merchant payments over RFC 0017

`@parity/product-sdk-merchant-payments` handles a merchant's sales, invoices, supplemental receipts and full refunds. The signing host owns the purse, coin secrets, cheque decryption, claims and finality. This is not the Polkadot Pay v1 `pay/cheque` QR flow or an RFC 0006 top-up. A sale collected that way has no RFC 0017 receivable to refund.

## Requirements

- A trusted signing host with [CoinPayment enabled](https://github.com/paritytech/trinity-user-agents/pull/2151). The published 0.34 client types alone do **not** establish that a host supports settlement. The 0.34 runtime returns `Unsupported`. The browser and paired hosts do not run coinage in this design.
- A payer product that understands the [proposed invoice encoding](https://github.com/paritytech/trinity-user-agents/blob/coinage-v3/01-design-docs/docs/design/coinage/layer-2-components.md#n3--invoice-payment). Direct payment by the phone's scanner without a product (N3) is deferred. Don't replace a working QR flow based on client method presence.
- A private, durable `recordStore` supporting structured clones (including `Map` and `Uint8Array`) and atomic replacement. Use one active instance per store, isolated by product, account and environment. The memory store is for tests only. Use an authenticated merchant operator and enforce store access and refund policy in the product. Identifiers on a sale are attribution, not authorization.

## Take a payment

```ts
import { createCoinPaymentClient } from "@parity/product-sdk/coin-payment";
import { createMerchantPaymentsSdk } from "@parity/product-sdk/merchant-payments";

const checkout = createMerchantPaymentsSdk({
    coinpayment: createCoinPaymentClient({ truapi }), // the host's injected client
    actor: { principalId: operatorId },
    merchantDisplayName: "Coffee Corner",
    recordStore,
    onError: (error, intentId) => showRecovery(intentId, error.code),
});
await checkout.resume();
const { intent } = await checkout.createIntent({
    scope: { merchantId, productId, scopeId: locationId },
    context: { appKind: "terminal", displayReference: orderNumber },
    saleAmount: { currency: "USD", value: "4.50" },
    paymentAsset: "dotUSD",
    idempotencyKey: orderId,
});
const { intentId } = intent;
const stop = checkout.subscribeIntentStatus({ intentId }, showStatus, showError);
const { invoice } = await checkout.createInvoice({
    intentId, channel: "embeddedQr", idempotencyKey: orderId,
});
showQr(invoice.qrPayload);
// When leaving the sale screen: stop(). Before switching accounts: checkout.close().
```

Use fresh opaque order IDs and reuse the same request and idempotency key for a retry. Creation, invoicing and refund keys are independent. A different request under the same key fails with `idempotencyConflict`. There is one receivable per sale. Call `getPurseStatus({ scope })` to read the host's reported balance in cents after creating an intent. It doesn't create a purse or imply spend permission.

For a EUR sale set `pricingMode: "eurQuote"` and supply `fxQuote` from a trusted source. `rateNumerator / rateDenominator` converts EUR cents to USD cents; `roundingMode` is `floor`, `ceil` or `halfUp`. The SDK never supplies an exchange rate. Amounts must be positive and fit in 32-bit cents. The earlier of the quote and sale deadlines closes the invoice to new deposits. A deposit already underway is still followed to its outcome.

The QR text is `coinage-invoice:` and the unpadded base64url of the SCALE-encoded version (1), receivable (32 bytes) and amount (little-endian u32 cents). For `deepLink` provide the compatible payer product's `payerUrl`; `invoice.deepLink` carries the QR text as its `invoice` query parameter. No scheme for a native scanner is assumed.

## Evidence and recovery

- A cheque is not payment. The SDK checks the receivable and amount and saves the sealed cheque before asking the host to deposit it. A rejected `BadCoins` candidate does not reserve the sale. `Clearing` never issues a receipt. Only `Done` at the exact invoice amount with a nonempty clearing root marks the sale paid. Failed deposits can have nonzero cleared value; the host owns automatic returns. Investigate mismatches rather than charging again.
- `getReceipt({ intentId })` returns no receipt until payment clears. The supplemental receipt includes a SHA-256 digest binding the invoice hash, cleared cents and clearing root. It is **not** a public settlement proof or a fiscal receipt. The private record retains the root, not the leaves identifying coins. The receipt is `issued` unless a configured `signReceipt` returns a signature over `receiptPayload(receipt)`. A signing failure does not undo a sale or change it to `signed`.
- Subscriptions replay persisted events starting at `fromSequence` (inclusive), then follow live changes. `resume()` reopens pending listeners and rejoins unfinished deposits by exact encrypted cheque. Repeat after a transport interruption. `close()` detaches subscriptions; it does not reverse payments. If a durable write fails, reopen from the last saved state before continuing. Keep your store: recovering funds from the host's secret alone does not recover merchant records or return paths.

## Refund a paid sale

```ts
const { refund } = await checkout.createRefundIntent({
    originalIntentId: intentId,
    refundAmount: intent.saleAmount,
    executionBasis: "originalPaymentReversal",
    idempotencyKey: reversalId,
});
const stopRefund = checkout.subscribeRefundStatus({ refundId: refund.refundId }, showRefund, showError);
```

The [host refunds the whole receivable](https://github.com/paritytech/trinity-user-agents/blob/coinage-v3/01-design-docs/docs/design/coinage/layer-2-components.md#k3--refund), not an arbitrary amount. Partial refunds and ledger-only credits are rejected. An EUR sale returns its original dotUSD amount, not a new quote. Keep the approved request and its key. Use `getRefund({ refundId })` to read without initiating anything. `resume()` never authorizes spending. To rejoin an interrupted refund, explicitly repeat the original request with the same key. A second key cannot start a competing refund.

Only final `Done` for the original payment amount with a nonempty root counts as refunded. Sending a refund cheque, a zero-value `Done`, or a partial clearance is not proof of repayment. A failed attempt retains the reported amount and root for reconciliation. Only an explicit `Failed` with no value returned allows a fresh attempt with a new key. A payer must have provided a return path and still be able to collect the refund.
