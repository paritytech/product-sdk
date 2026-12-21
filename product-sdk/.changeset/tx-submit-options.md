---
"@parity/product-sdk-tx": minor
"@parity/product-sdk": minor
---

`submitAndWatch` and `batchSubmitAndWatch` take `txOptions`, polkadot-api's own options for the transaction, and hand them to it as they are: the asset the fee is paid in, a nonce, a tip. A `mortality` among them replaces the one `mortalityPeriod` sets. `TxDispatchError` carries `txHash` and `block`, the transaction that failed and the block it failed in, when `submitAndWatch` reports the failure. Contract calls do not take `txOptions`.
