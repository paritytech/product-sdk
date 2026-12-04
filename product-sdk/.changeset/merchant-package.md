---
"@parity/product-sdk-merchant": minor
"@parity/product-sdk": minor
---

Add `@parity/product-sdk-merchant`, the merchant side of Polkadot Pay: build the payment link for a QR code, derive the Statement Store topic the Polkadot App pays to, and decrypt the payment it publishes. Amounts are never rounded. `@parity/product-sdk-merchant/testing` pays a link without a phone and ships the format's shared test vectors. Expose the package through `@parity/product-sdk/merchant`.
