---
name: product-sdk-merchant
description: >
  Use when a product or server needs to receive a Polkadot Pay payment: creating a request,
  listening for decrypted payment candidates, collecting coins, and distinguishing receipt
  from settlement. Covers @parity/product-sdk-merchant and its /testing entry.
---

# Taking a Polkadot Pay payment as a merchant

`@parity/product-sdk-merchant` (also `@parity/product-sdk/merchant`) holds the
merchant side of the X25519 v1 format. It does not move funds.

## Request and listen

1. Call `createPaymentRequest({ id, amount, name })` once per sale and save
   the returned private key in private storage before showing `request.link`
   as a QR code. Use a fresh, opaque id of ASCII letters and digits.
2. Obtain `getStatementStore()` from `@parity/product-sdk-host`. If available,
   call `subscribePayment(store, request, onCandidate, { onError })` and
   unsubscribe when the sale is closed. Rebuild a saved request with its
   original fields and `privateKey`; never generate a new key for that link.
3. The candidate callback reports receipt only: id and quoted amount match,
   but anyone who saw the link can send a matching statement.
4. Use the merchant's settlement authority to collect the coins. In a product
   that uses the host payment manager, await `getPaymentManager()` and call
   `manager.topUp({ id, amount, source: { tag: "Coins", value: { sr25519SecretKeys } } })`
   if it is available. Use the saved order's amount in the asset's base units,
   a durable attempt id, and `0x`-prefixed hex strings for the coin bytes.
   Follow that id via `subscribeTopUpStatus`; only enough finalized value
   makes the sale paid. If the host already knows the id, follow rather than
   resubmitting a new claim.
5. Guard against duplicate coins and delivery in the settlement ledger, never
   by comparing encrypted statement bytes. A new candidate for an unpaid
   sale can still be useful. Reject empty or internally duplicate coin sets.

For an independent server transport, use `buildPaymentLink`, `paymentTopic`,
and `decryptPayment` directly. Skip `PaymentFormatError` and
`PaymentDecryptError` for unreadable messages. Handle `PaymentCoinLimitError`
separately; a real payment may exceed the default 128-coin policy. An invalid
saved key or a limit that is not a positive safe integer is a `PaymentInputError`,
not an unreadable message.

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

- It does not keep keys, collect coins, check their value, or mark an order paid.
- It uses the supplied Statement Store subscription. It does not add a background receiver or bypass host permissions.
