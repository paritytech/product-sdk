# @parity/product-sdk-merchant

Create a Polkadot Pay request and show its link as a QR code. The Polkadot App
sends an encrypted payment to the Statement Store. The SDK opens it and hands
it back for collection through the host.

```ts
import { getPaymentManager, getStatementStore } from "@parity/product-sdk-host";
import {
    collectPayment,
    createPaymentRequest,
    subscribePayment,
    type PaymentDataV1,
} from "@parity/product-sdk-merchant";

const id = crypto.randomUUID().replaceAll("-", "");
const request = createPaymentRequest({ id, amount: "4.50", name: "Coffee Corner" });
// Save the request privately before showing request.link as a QR code.

const [store, manager] = await Promise.all([getStatementStore(), getPaymentManager()]);
if (!store || !manager) throw new Error("Payments are unavailable in this host");

// Queue candidates privately. Start at most one collection at a time for this sale.
const receipt = subscribePayment(store, request, queueCandidate, { onError: onPaymentError });
const startCollection = (payment: PaymentDataV1) =>
    collectPayment(manager, payment, {
        amount: orderUnits, // From the saved order.
        onUpdate: ({ state }) => showSale(state), // Only "paid" marks the sale paid.
        onError: onPaymentError,
    });
// On close: receipt.unsubscribe() and unsubscribe from any active collection.
```

Use a fresh, opaque id for each sale. Reopen with the same `id`, `amount`, `name`
and saved `privateKey` to keep the same link. Keep the key in private storage;
never include it in the QR or logs. `onPaymentError` receives a coin-limit
error, a host setup error, a subscription interruption, or a collection the
host refused. The host example uses the APIs in `@parity/product-sdk-host@0.37.2`.

## Receive

`subscribePayment` hands back each distinct candidate whose id and quoted amount
match the request once per subscription. It identifies a candidate by its
unordered set of coin accounts, not the encrypted bytes or the order of the
coins. A candidate with no coins, invalid coin keys, or a repeated coin is
skipped. Two different candidates can share coins; receiving one does not
prove or prevent settlement of the other. A reopened subscription can hand
back a candidate again. Save any candidate you need to retry in private storage
before starting collection; a previous statement may no longer be available.

## Collect

Anyone who has seen the link can send a matching id and amount. That amount is
only the sender's claim, so `collectPayment` asks the host to collect `amount`,
the sale's amount in the purse asset's base units taken from the saved order,
and reports how far it got:

| State | Meaning | Mark the sale paid? |
|---|---|---|
| `collecting` | The host is waiting for the coins or moving them. | No |
| `confirming` | The full amount was moved in a recent block, which can still be undone. | No |
| `paid` | The full amount was moved for good. | Yes |
| `short` | Less than the amount was moved; `collected` says how much. | No |
| `failed` | Nothing was moved. | No |

`paid`, `short` and `failed` are final, and the status subscription stops by
itself. An interruption is not a final outcome. If the outcome is unknown or
the start failed, call `collectPayment` with the saved candidate and the same
sale id, amount and purse. It follows the existing collection if the host
already accepted it. Unsubscribing stops updates, not the host's collection.
Changing the sale, amount, purse or coin set creates a distinct collection; it
cannot reuse the earlier collection's `paid` outcome. Omit `into` for the main
purse; not all hosts support custom purses.

Track collection separately from candidate receipt. Do not collect two candidates
for one order concurrently, start another collection while the outcome is unknown,
or collect again after the order is paid. If collection ends `short`, some money
has already moved: reconcile that amount against the order before requesting
more. Close both subscriptions when leaving the sale or changing accounts.

## Servers and protocol support

The package has two layers:

- The payment format: `buildPaymentLink`, `paymentTopic`, `decryptPayment`,
  the key helpers, `parseAmount` and the test vectors. These need no host and
  run on any server.
- `createPaymentRequest`, `subscribePayment` and `collectPayment` build on it
  for products running inside a host. They take the host's Statement Store and
  payment manager as arguments rather than importing them.

A server collects with its own account and usually watches many sales over one
connection, so it uses the format layer with its own listener:

```ts
import { decryptPayment, PaymentDecryptError, PaymentFormatError } from "@parity/product-sdk-merchant";

// Subscribe to `paymentTopic(sale.id)` for every open sale, then for each statement's data:
function onStatement(sale: SavedSale, data: Uint8Array) {
    let payment;
    try {
        payment = decryptPayment({ data, privateKey: sale.privateKey });
    } catch (error) {
        if (error instanceof PaymentDecryptError || error instanceof PaymentFormatError) return; // not for this sale
        throw error; // a PaymentCoinLimitError needs a decision; a PaymentInputError is a setup bug
    }
    if (payment.id !== sale.id || payment.amount !== sale.amount) return;
    // Check the coins' value on chain, then collect them; deduplicate by coins as above.
}
```

A server can also pass a compatible adapter to `subscribePayment`: `subscribe`
receives `{ matchAll: [topic] }`, delivers pages shaped like
`{ statements: [{ data: "0x…" }] }`, and returns a handle with `unsubscribe`
and `onInterrupt`. `onInterrupt` registers a listener and returns its cleanup.

The current Android and iOS senders use the X25519 v1 format, as does
[Polkadot Pay Server](https://github.com/paritytech/polkadot-pay-server-community/pull/4)
since the December 8, 2026 migration. Older P-256/AES-GCM links and statements
are not supported. Names are display-only; omit literal `%` from payee labels
for iOS versions that percent-decode them twice.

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
| `PaymentInputError` | Local configuration is invalid: for example, a bad id, key length or coin limit, an amount or purse outside the host's bounds, or a collection candidate with invalid, missing or repeated coins. |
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
The merchant tests also check the iOS app's committed SCALE payload vector
and a separately framed and encrypted payment from Counter's regression suite.
