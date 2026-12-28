---
"@parity/product-sdk": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-react-renderer": minor
"@parity/product-sdk-renderer": minor
"@parity/product-sdk-reputation": minor
"@parity/product-sdk-terminal": minor
---

**Pair with a truapi 0.35.0 host.** `@parity/truapi` moves from `^0.34.0` to `^0.35.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `8a3547dc87865cf2` to `e6d88d12107bf8d6`, so the schema a product speaks no longer matches a host still on 0.34.0. Every host surface has to move in the same window: an older host refuses statement submits and `observeOperationStatus` for NFT purses from this release.

- **Product storage is kept per wallet**, with separate values for the signed-out state. A sign-in, sign-out or wallet switch changes what a key returns, so read values again after one. This also covers what the SDK stores there, such as the selected account and `SessionKeyManager`'s keys. The host gives values stored before the update to one owner, usually the first wallet restored or signed in.
- **Breaking:** each `failed` item of an NFT purse operation's `Incomplete` status is now `{ key, reason }` instead of a key. `reason` is `MovedByOtherParty`, `TimedOut`, `Unfunded`, `MovesExhausted` or `Other`. The host package exports `NftPurseFailedItem` and `NftPurseFailureReason`.
- On a light-client host, a statement submit now succeeds once the statement is handed to the network. A store can still drop it, for instance when the account is full, and the product is not told.
- A cheque made by a host on one side of this update cannot be deposited by a host on the other.
- `isInsideContainer` finds `__HOST_API_TRANSPORT__` on the global object, so it also works in a worker script. A test that fakes `window` as a separate object has to define the transport on the global object.
- The terminal keeps storage per wallet too, and still reads values that earlier releases stored. An earlier release does not read values this one writes.
