---
"@parity/product-sdk-merchant": minor
"@parity/product-sdk": minor
---

Add `@parity/product-sdk-merchant` (also `@parity/product-sdk/merchant`) to create Polkadot Pay requests and listen for payment candidates without wiring the link, topic, and decryption separately. Amounts are never rounded. Receipt does not prove settlement. Low-level wire helpers support independent transports, and `/testing` ships synthetic interoperability vectors and payer helpers.
