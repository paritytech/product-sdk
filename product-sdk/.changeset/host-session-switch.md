---
"@parity/product-sdk-signer": patch
---

When the host replaces the session with another user's, with no sign-out between, the signer now switches to that user's account. `HostProvider` fetches the product account again each time the host sends `Connected` while signed in, without the name, and reports it only when its address changed; a new user with no product account clears the previous one's. It also watches the sign-in status from before the ChainSubmit permission request, so a sign-out or new session while that prompt is open counts. `SignerManager` treats a host account list that shares no account with its own as a new user: it selects the first account and fires `onConnect`, aborting the previous user's.
