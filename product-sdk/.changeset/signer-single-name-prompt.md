---
"@parity/product-sdk-signer": patch
---

The host provider no longer asks for the user's name again while a request for the same account is still open, so a user isn't prompted twice when the host updates its session. `connect()` now asks for the name after it has the account, so a user with no account isn't prompted at all.
