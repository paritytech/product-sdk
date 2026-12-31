---
name: product-sdk-merchant
description: >
  Use when a product or server needs to receive a Polkadot Pay payment: creating a request,
  listening for decrypted payment candidates, collecting coins, and distinguishing receipt
  from settlement. Covers @parity/product-sdk-merchant and its /testing entry.
---

# Taking a Polkadot Pay payment as a merchant

`@parity/product-sdk-merchant` (also `@parity/product-sdk/merchant`) holds the
merchant side of the X25519 v1 format. It moves funds only through the host's
payment manager, in `collectPayment`.

## Request, receive and collect (products in a host)

1. Call `createPaymentRequest({ id, amount, name })` once per sale and save
   the returned private key in private storage before showing `request.link`
   as a QR code. Use a fresh, opaque id of ASCII letters and digits.
2. Obtain `getStatementStore()` and `getPaymentManager()` from
   `@parity/product-sdk-host`. If both are available, call
   `subscribePayment(store, request, onPayment, { onError })` and unsubscribe
   when the sale is closed. Rebuild a saved request with its original fields
   and `privateKey`; never generate a new key for that link.
3. `onPayment` receives each matching coin set once per subscription. It
   reports receipt only: anyone who saw the link can send a matching statement.
   Save a candidate privately before collecting so you can retry if the
   statement expires.
4. Call `collectPayment(manager, payment, { amount, onUpdate, onError })` with
   the saved order's amount in the purse asset's base units. Omit `into` for the
   main purse. Mark the sale paid only on `{ state: "paid" }`. `confirming` can
   still be undone; `short` means some money moved and `failed` means none did.
   If the outcome is unknown, retry the same candidate with the same amount
   and purse rather than starting a different collection. Do not collect
   multiple candidates concurrently for a single sale or collect again after
   it is paid. Unsubscribe from both watches when leaving or changing accounts;
   this stops updates, not collection.

## Servers

A server collects with its own account, so it uses only the format layer:
`buildPaymentLink`, `paymentTopic` and `decryptPayment`, with its own
Statement Store listener. Skip `PaymentFormatError` and `PaymentDecryptError`
for unreadable messages. Handle `PaymentCoinLimitError` separately; a real
payment may exceed the default 128-coin policy. An invalid saved key or a
limit that is not a positive safe integer is a `PaymentInputError`, not an
unreadable message. Deduplicate by coins, never by statement bytes, and check
the coins' value on chain before collecting. Polkadot Pay Server uses this
format since its December 8, 2026 migration; the older P-256/AES-GCM format
is not supported.

## Amounts never round

`parseAmount` refuses anything that is not a plain decimal with at most two places, zero, or more than `MAX_AMOUNT` (10000), with an `AmountError` whose `reason` is `"format"`, `"zero"` or `"too_large"`. A computed amount, such as a percentage tip, must be rounded to cents by the caller first, where the cashier sees it.

## Testing without a phone

```ts
import { encryptPayment } from "@parity/product-sdk-merchant/testing";

const data = encryptPayment({
    publicKey,
    payment: { amount: "4.50", timestamp: BigInt(Date.now()), coins, id: "sale42" },
});
```

The synthetic `vectorsV1` also ship at
`@parity/product-sdk-merchant/vectors/v1.json` for tests in other languages.

## What this package does not do

- It does not keep keys or orders, and it does not mark an order paid; `collectPayment` reports `paid` and the product records it.
- It does not collect on a server: servers sign their own transfers.
- It uses the supplied Statement Store subscription. It does not add a background receiver or bypass host permissions.
