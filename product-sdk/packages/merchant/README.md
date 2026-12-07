# @parity/product-sdk-merchant

Create a Polkadot Pay request and show its link as a QR code. The Polkadot App
sends an encrypted payment to the Statement Store. The SDK opens it, hands it
back once, and collects its coins through the host.

```ts
import { getPaymentManager, getStatementStore } from "@parity/product-sdk-host";
import { collectPayment, createPaymentRequest, subscribePayment } from "@parity/product-sdk-merchant";

const id = crypto.randomUUID().replaceAll("-", "");
const request = createPaymentRequest({ id, amount: "4.50", name: "Coffee Corner" });
// Save the request privately before showing request.link as a QR code.

const [store, manager] = await Promise.all([getStatementStore(), getPaymentManager()]);
if (!store || !manager) throw new Error("Payments are unavailable in this host");

const subscription = subscribePayment(
    store,
    request,
    (payment) =>
        collectPayment(manager, payment, {
            amount: orderUnits,
            onUpdate: ({ state }) => showSale(state), // "paid" is the only state that marks the sale paid
            onError: onPaymentError,
        }),
    { onError: onPaymentError },
);
// On close: subscription.unsubscribe().
```

Use a fresh, opaque id for each sale. Reopen with the same `id`, `amount`, `name`
and saved `privateKey` to keep the same link. Keep the key in private storage;
never include it in the QR or logs. `onPaymentError` receives a coin-limit
error, a subscription interruption, or a collection the host refused.

## Receive

`subscribePayment` hands back each payment whose id and quoted amount match the
request once. One payment can arrive as several different statements, so
payments are told apart by their coins: a statement with no coins, a repeated
coin, or a coin already handed back is skipped. A reopened subscription can hand
back a payment again; collecting it again is safe (see below).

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

`paid`, `short` and `failed` are final, and the collection stops by itself.
Each state is reported once. The host collection id is derived from the sale
id, the amount and the coins. Collecting the same payment again, for example
after a restart, follows the first collection instead of starting another, and
coins already collected for one sale never count towards another.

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

A server that watches one sale at a time can still use `subscribePayment`: any
object whose `subscribe({ matchAll: [topic] }, callback)` calls back with
`{ statements: [{ data: "0x…" }] }` will do.

The package implements the X25519 v1 format used by the Polkadot App. It is not
compatible with the older P-256/AES-GCM format still used on the payment
server's `main` branch at the time of review.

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
| `PaymentInputError` | Local configuration is invalid, for example a bad id, key length or coin limit, or `collectPayment` got a non-positive amount or a payment with no or repeated coins. Fix setup before listening. |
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
