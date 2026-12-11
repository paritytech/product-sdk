---
"@parity/product-sdk-signer": minor
"@parity/product-sdk": minor
---

`SignerManager` no longer reconnects without end while the user is signed out of the host.

- `HostProvider` treats the host's status as whether the user is signed in. `onStatusChange` fires only when that changes, not for the status the host sends when the subscription opens. A sign-out also clears the accounts through `onAccountsChange`, and a sign-in fetches them again and reports them there.
- `SignerManager` no longer reconnects on a host status. On a sign-out it stays `connected` with no account, as when the app opens signed out, and aborts a running `onConnect`. On a sign-in it selects the account and fires `onConnect` again.
- An account list that arrives while the manager has none is now selected as on connect, for any provider.
