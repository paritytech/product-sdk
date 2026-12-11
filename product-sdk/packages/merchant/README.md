# @parity/product-sdk-merchant

Create a Polkadot Pay request and show its link as a QR code. The Polkadot App
sends an encrypted payment to the Statement Store. The SDK opens matching
payments and hands them back for collection; it does not move funds or mark
orders paid.

```ts
import { getStatementStore } from "@parity/product-sdk-host";
import { createPaymentRequest, subscribePayment } from "@parity/product-sdk-merchant";

const id = crypto.randomUUID().replaceAll("-", "");
const request = createPaymentRequest({ id, amount: "4.50", name: "Coffee Corner" });
const store = await getStatementStore();
if (!store) throw new Error("The payment inbox is unavailable");

// Save the request privately before showing request.link as a QR code.
const subscription = subscribePayment(store, request, onCandidate, { onError: onPaymentError });
// On close: subscription.unsubscribe().
```

`onCandidate` receives decrypted payments whose id and quoted amount match the
request. It may be called again for the same payment, including after reopening.
`onPaymentError` receives a coin-limit error or a subscription interruption.
Use a fresh, opaque id for each sale. Reopen with the same `id`, `amount`, `name`
and saved `privateKey` to keep the same link. Keep the key in private storage;
never include it in the QR or logs.

## Collect and confirm

Anyone who has seen the link can send a matching id and amount. That amount is
only the sender's claim. Check the coins and track the amount actually settled
in the asset expected by the order. Mark it paid only after the full amount has
settled. Pending and short collections do not count as paid.

The host's payment manager can collect coins. `topUpId` below is the stable,
persisted id for this collection attempt, not the payment link id.

```ts
import { getPaymentManager, toHex } from "@parity/product-sdk-host";

const manager = await getPaymentManager();
if (!manager) throw new Error("Payment collection is unavailable");

await manager.topUp({
    id: topUpId,
    amount: expectedAssetUnits,
    source: {
        tag: "Coins",
        value: { sr25519SecretKeys: payment.coins.map(toHex) },
    },
});
const status = manager.subscribeTopUpStatus(topUpId, onCollectionStatus);
```

`expectedAssetUnits` comes from the saved order and the payment asset's units,
not from the statement. A full `Claimed` result counts only when `finalized` is
true. `ClaimedPartially` reports a short collection, not a fully paid sale.
Starting `topUp` is not confirmation; if a persisted attempt is already known
to the host, follow its status under the same id rather than creating a new one.

Deduplicate by sale and by coin identities in your settlement ledger, not by
statement bytes: different envelopes can describe the same v1 payment. Do not
discard later candidates just because the sale id matches an earlier unpaid
attempt. Reject an empty or internally duplicate coin set before collecting.

## Servers and protocol support

The wire helpers (`buildPaymentLink`, `paymentTopic`, `decryptPayment` and
the key helpers) work without a host, for example on a server using its own
Statement Store transport. The package implements the X25519 v1 wire format
used by the Polkadot App. It is not compatible with the older P-256/AES-GCM
format still used on the payment server's `main` branch at the time of review.

## Amounts

`parseAmount` accepts a decimal with at most two places and returns it with exactly two (`"12.5"` becomes `"12.50"`). It never rounds. It refuses `"12.345"`, `"1e3"`, `" 7"`, zero, and anything above `MAX_AMOUNT` (10000) with an `AmountError` that names the reason. `buildPaymentLink` runs it on the amount you pass. Round to cents where the cashier sees the result, before you build the link.

## Untrusted statements

`decryptPayment` refuses non-canonical lengths, invalid UTF-8 and trailing
bytes. Returned coins are independent of the input buffer. A merchant can set
`maxCoins` to a positive safe integer. The default is 128, a local policy
limit, not a protocol limit: a real payment using many small coins can exceed
it. Adjust the cap before retrying only if the merchant is willing to handle
more coins.

## Keys

`generatePaymentKeypair` creates a fresh keypair for one payment. To reopen a
request with the same link, pass its saved private key to `createPaymentRequest`.
`paymentPublicKey(privateKey)` is also available for low-level integrations.

## Errors

| Error | Thrown when |
|---|---|
| `AmountError` | Amount is not payable. `reason` is `"format"`, `"zero"` or `"too_large"`. |
| `PaymentInputError` | Local configuration is invalid, for example a bad id, key length or coin limit. Fix setup before listening. |
| `PaymentFormatError` | The incoming bytes are not in the v1 format. |
| `PaymentDecryptError` | The incoming bytes cannot be opened with the supplied key. |
| `PaymentCoinLimitError` | A candidate exceeds the merchant's configured coin cap. |

All extend `ProductMerchantError`. `subscribePayment` skips unreadable
statements but surfaces a coin-limit error; it does not silently skip a bad
merchant key or invalid limit.

## Testing

`@parity/product-sdk-merchant/testing` exports:

- `encryptPayment` and the wire encoders/decoders to run tests without a phone;
- `vectorsV1`, the synthetic reference vectors for this format.

The same JSON ships at `@parity/product-sdk-merchant/vectors/v1.json`. These
vectors pin the wire bytes and are not recordings of payments from a phone.
