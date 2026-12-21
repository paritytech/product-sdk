---
"@parity/product-sdk-signer": patch
---

When the host replaces the session with another user's, with no sign-out between, the signer now switches to that user's account. `HostProvider` fetches the accounts again each time the host sends `Connected` while signed in, and reports them only when they changed. `SignerManager` treats an account list that shares no account with its own as a new user: it selects the first account and fires `onConnect`, aborting the previous user's.
