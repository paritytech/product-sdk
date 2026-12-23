---
"@parity/product-sdk-signer": patch
---

When the host replaces the session with another user's, with no sign-out between, the signer now switches to that user's account. `HostProvider` fetches the product account again each time the host sends `Connected` while signed in, without the name, and reports it only when its address changed, then again with the name once the host gives it. `onConnect` therefore gets the new user's account without its name; the name follows in the manager's state. A new user with no product account, or one the host still refuses as signed out, clears the previous user's account. It also watches the sign-in status from before the ChainSubmit permission request, so a sign-out or new session while that prompt is open counts. `SignerManager` treats a host account list that shares no account with its own as a new user: it selects the first account and fires `onConnect`, aborting the previous user's.
