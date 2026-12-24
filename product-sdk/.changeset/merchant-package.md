---
"@parity/product-sdk-merchant": minor
"@parity/product-sdk": minor
---

Add `@parity/product-sdk-merchant` (also `@parity/product-sdk/merchant`) to take Polkadot Pay payments in a host product: `createPaymentRequest` builds the link, `subscribePayment` hands back each matching payment once, and `collectPayment` collects its coins through the host and reports `collecting`, `confirming`, `paid`, `short` or `failed`. Collecting a payment again follows the first collection. Amounts are never rounded. The payment format helpers work without a host, for servers with their own listener, and `/testing` ships synthetic interoperability vectors and payer helpers.
