---
name: product-sdk-merchant
description: >
  Use when a product, server or script needs to take a Polkadot Pay payment as a merchant:
  building the polkadotapp://pay/cheque payment link for a QR code, deriving the Statement Store
  topic the Polkadot App pays to, decrypting the payment it publishes, checking the amount, or
  paying a link from a test. Covers @parity/product-sdk-merchant and its /testing entry.
---

# Taking a Polkadot Pay payment as a merchant

`@parity/product-sdk-merchant` (also `@parity/product-sdk/merchant`) holds the merchant side of the payment format. It needs no host.

## Flow

1. `generatePaymentKeypair()` makes a fresh X25519 keypair for this payment. Keep the private key until the payment arrives. Never reuse a keypair.
2. `buildPaymentLink({ id, amount, publicKey, name? })` returns the link to show as a QR code. `id` is letters and digits only. `amount` goes through `parseAmount`.
3. Subscribe to `paymentTopic(id)` on the Statement Store, with `@parity/product-sdk-statement-store` in a product or a node RPC on a server.
4. For each statement, call `decryptPayment({ privateKey, data })`. Skip statements that throw `PaymentFormatError` or `PaymentDecryptError`: anyone who saw the link can publish to the topic. Decoding is bounded and strict, and refuses more than `MAX_COINS_PER_PAYMENT` (128) coins unless you pass `maxCoins`.
5. Accept the payment only when `payment.id === id` and `payment.amount` equals the link's amount exactly, and refuse duplicate or zero coins. Then collect `payment.coins` (64-byte sr25519 coin secrets), for example with the host's `paymentTopUp` from Coins.

If you store only a payment's private key, `paymentPublicKey(privateKey)` rebuilds its public key for the link.

```ts
import {
    buildPaymentLink,
    decryptPayment,
    generatePaymentKeypair,
    parseAmount,
    paymentTopic,
} from "@parity/product-sdk-merchant";

const amount = parseAmount("4.5"); // "4.50"
const keypair = generatePaymentKeypair();
const link = buildPaymentLink({ id: "sale42", amount, publicKey: keypair.publicKey });
const topic = paymentTopic("sale42");

const payment = decryptPayment({ privateKey: keypair.privateKey, data });
const paid = payment.id === "sale42" && payment.amount === amount;
```

## Amounts never round

`parseAmount` refuses anything that is not a plain decimal with at most two places, zero, or more than `MAX_AMOUNT` (10000), with an `AmountError` whose `reason` is `"format"`, `"zero"` or `"too_large"`. A computed amount, such as a percentage tip, must be rounded to cents by the caller first, where the cashier sees it.

## Testing without a phone

```ts
import { encryptPayment, vectorsV1 } from "@parity/product-sdk-merchant/testing";

const data = encryptPayment({ publicKey: keypair.publicKey, payment: { amount: "4.50", timestamp: BigInt(Date.now()), coins, id: "sale42" } });
```

`vectorsV1` pins the format byte for byte. Run it in any new implementation, merchant or payer.

## What this package does not do

- It does not subscribe to the Statement Store or keep keys.
- It does not collect coins or check their value on chain.
- It is not the host payment manager (`getPaymentManager` in `@parity/product-sdk-host`), where a product asks the user to pay.
