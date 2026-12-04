# @parity/product-sdk-merchant

The merchant side of Polkadot Pay. A merchant shows a payment link as a QR code. The Polkadot App pays it by publishing an encrypted payment to the Statement Store under the link's topic. The merchant opens that payment and collects its coins.

This package builds the link, derives the topic, and opens the payment. It needs no host, so it runs in a product, on a payment server, or in a test script. Subscribing to the Statement Store, keeping the payment key, and collecting the coins stay with the caller.

```ts
import {
    buildPaymentLink,
    decryptPayment,
    generatePaymentKeypair,
    paymentTopic,
} from "@parity/product-sdk-merchant";

const keypair = generatePaymentKeypair();
const link = buildPaymentLink({
    id: "sale42",
    amount: "4.50",
    publicKey: keypair.publicKey,
    name: "Coffee Corner",
});
// Show `link` as a QR code, then subscribe to paymentTopic("sale42").

// For each statement on that topic:
const payment = decryptPayment({ privateKey: keypair.privateKey, data: statementData });
if (payment.id === "sale42" && payment.amount === "4.50") {
    // Collect payment.coins, e.g. with the host's paymentTopUp from Coins.
}
```

Anyone who has seen the link can publish to its topic. Check the id and the amount before collecting, and expect statements that fail to decrypt.

## Amounts

`parseAmount` accepts a decimal with at most two places and returns it with exactly two (`"12.5"` becomes `"12.50"`). It never rounds. It refuses `"12.345"`, `"1e3"`, `" 7"`, zero, and anything above `MAX_AMOUNT` (10000) with an `AmountError` that names the reason. `buildPaymentLink` runs it on the amount you pass. Round to cents where the cashier sees the result, before you build the link.

## Errors

| Error | Thrown when |
|---|---|
| `AmountError` | An amount is not payable. `reason` is `"format"`, `"zero"` or `"too_large"`. |
| `PaymentFormatError` | Bytes are not a payment in this format. |
| `PaymentDecryptError` | A payment was not encrypted for the key you passed. |

## Testing

`@parity/product-sdk-merchant/testing` exports:

- `encryptPayment`, which builds the statement data the App would publish, so a test can pay a link without a phone;
- `vectorsV1`, the shared test vectors for this format.

The same vectors are `src/vectors/v1.json` in the repository. They pin a complete payment with its intermediate values, statement data that must fail to open, topics, amounts and links. Every implementation of the format, merchant or payer, in any language, should pass them.
