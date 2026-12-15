---
"@parity/product-sdk-contracts": patch
---

A contract call the SDK sizes from a dry-run no longer reverts on chain when it frees storage after charging for more. `.tx()` and `.prepare()` set `storage_deposit_limit` to the dry-run's `max_storage_deposit`, the most the call holds while it runs, where they used `storage_deposit`, the net charge once it ends. A dotNS `commit` and `register` built by the SDK both reverted for this reason. A `storageDepositLimit` passed in the options is still used as given.
