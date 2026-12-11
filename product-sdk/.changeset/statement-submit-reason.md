---
"@parity/product-sdk-statement-store": patch
---

`publish` no longer reports every host refusal as `Statement submission rejected: {}`. A `StatementSubmitError` now carries the host's reason in its message, such as `UnableToSign` or `accountFull`, and keeps the thrown error as its `cause`. A `StatementConnectionError` from the transport is returned as is instead of being wrapped as a refusal.
