# @parity/product-sdk-reputation

## 0.5.0

### Minor Changes

- 59800cd: **Pair with a truapi 0.35.0 host.** `@parity/truapi` moves from `^0.34.0` to `^0.35.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `8a3547dc87865cf2` to `e6d88d12107bf8d6`, so the schema a product speaks no longer matches a host still on 0.34.0. Every host surface has to move in the same window: an older host refuses statement submits and `observeOperationStatus` for NFT purses from this release.

  - **Product storage is kept per wallet**, with separate values for the signed-out state. A sign-in, sign-out or wallet switch changes what a key returns, so read values again after one. This also covers what the SDK stores there, such as the selected account and `SessionKeyManager`'s keys. The host gives values stored before the update to one owner, usually the first wallet restored or signed in.
  - **Breaking:** each `failed` item of an NFT purse operation's `Incomplete` status is now `{ key, reason }` instead of a key. `reason` is `MovedByOtherParty`, `TimedOut`, `Unfunded`, `MovesExhausted` or `Other`. The host package exports `NftPurseFailedItem` and `NftPurseFailureReason`.
  - On a light-client host, a statement submit succeeds once the statement is handed to the network. A store can still drop it, for instance when the account is full, and the product is not told.
  - A cheque made by a host on one side of this update cannot be deposited by a host on the other.
  - `isInsideContainer` finds `__HOST_API_TRANSPORT__` on the global object, so it also works in a worker script. A test that fakes `window` as a separate object has to define the transport on the global object.
  - The terminal keeps storage per wallet too, and still reads values that earlier releases stored. An earlier release does not read values this one writes.

### Patch Changes

- @parity/product-sdk-contracts@0.12.5
- @parity/product-sdk-tx@0.5.18

## 0.4.1

### Patch Changes

- @parity/product-sdk-contracts@0.12.4
- @parity/product-sdk-tx@0.5.17

## 0.4.0

### Minor Changes

- d696841: **Pair with a truapi 0.34.0 host.** `@parity/truapi` moves from `^0.33.0` to `^0.34.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `4bc9188c850e3b8c` to `8a3547dc87865cf2`, so the schema a product speaks no longer matches a host still on 0.33.0. Every host surface has to move in the same window.

  Text takes four more styles, `HeadlineMedium`, `HeadlineSmall`, `TitleExtraLarge` and `TitleLarge`, and `validateFace` accepts them.

  - `isInsideContainer` is true inside an iframe or with an injected `__HOST_API_TRANSPORT__`; `__HOST_API_PORT__` and `__HOST_WEBVIEW_MARK__` no longer count.
  - `registerRoom` takes truapi 0.34's room: its `icon` is an `ImageSource` and its `config` has no `reportSeen`, since the host reports `Seen` itself when the product keeps the messages.
  - Signing requests no longer carry `contacts`.
  - The terminal adapter hands the core the stack as a build config (`*.build.json`, version 1) and its descriptor, with the reserved-values policy inside the config.
  - On a stack whose TLD isn't `dot` (Paseo), a `.dot` product id is the stack's `<name>.<tld>` product: its product accounts are new addresses to fund, and data stored under the `.dot` id is not read. The terminal adapter and auth client resolve a `.dot` `appId` or `productId` this way.

### Patch Changes

- Updated dependencies [aa611e6]
  - @parity/product-sdk-contracts@0.12.3
  - @parity/product-sdk-tx@0.5.16

## 0.3.0

### Minor Changes

- a4d939c: `HonourSubject` covers three kinds of subject, matching the host's `honour.vote`:

  - `{ tag: "DotNs", value: asProductId("chess.dot") }`: a product or a person by dotNS name. ID: `blake2b-256("honour/subject/dotns:" ++ name)`.
  - `{ tag: "Tag", value: "rust" }`: a word anyone can vote on, shared by every product. ID: `blake2b-256("honour/subject/tag:" ++ tag)`.
  - `{ tag: "Item", value: { scope: asProductId("market.dot"), id: "item-8f3a" } }`: something that belongs to a dotNS name, a product's or a person's. ID: `blake2b-256("honour/subject/item:" ++ scope ++ "/" ++ id)`.

  The `Product` subject is replaced by `DotNs`, and its ID changes from the `honour/subject/product:` prefix to `honour/subject/dotns:`. To migrate, replace `tag: "Product"` with `tag: "DotNs"` and recompute any subject ID stored under the old prefix. `honourSubjectId` fails with `ReputationInputError` for a tag that is not 1 to 128 bytes of `a-z`, `0-9`, `-`, `_`, or an item ID that is not 1 to 128 bytes of `a-z`, `0-9`, `-`, `.`, `_`, `/`, since the host does not vote on such subjects.

  On a stack with its own TLD, such as `paseo`, the host votes on a `.dot` name under that TLD, in a `DotNs` subject and in an item's `scope` alike, so a product there hashes `chess.paseo`, not `chess.dot`. The host refuses a name under any other TLD. `STACK_TLDS` from `@parity/product-sdk-descriptors/stacks` gives the TLD of each environment.

### Patch Changes

- @parity/product-sdk-contracts@0.12.2
- @parity/product-sdk-tx@0.5.15

## 0.2.1

### Patch Changes

- @parity/product-sdk-contracts@0.12.1
- @parity/product-sdk-tx@0.5.14

## 0.2.0

### Minor Changes

- 9a82d4a: **Compute Honour subject ids and read many Honour scores in one request.**

  `honourSubjectId` hashes a subject, such as `{ tag: "Product", value: asProductId("chess.dot") }`, into the id the People chain keys scores by, `blake2b-256("honour/subject/product:" ++ id)`. `readHonourTallies` reads the scores of up to `MAX_HONOUR_TALLY_READ_IDS` (1000) subject ids at one block in one storage request.

### Patch Changes

- Updated dependencies [9a82d4a]
  - @parity/product-sdk-errors@0.3.0
  - @parity/product-sdk-contracts@0.12.0
  - @parity/product-sdk-tx@0.5.13

## 0.1.5

### Patch Changes

- @parity/product-sdk-contracts@0.11.12
- @parity/product-sdk-tx@0.5.12

## 0.1.4

### Patch Changes

- @parity/product-sdk-contracts@0.11.11
- @parity/product-sdk-tx@0.5.11

## 0.1.3

### Patch Changes

- @parity/product-sdk-contracts@0.11.10
- @parity/product-sdk-tx@0.5.10

## 0.1.2

### Patch Changes

- @parity/product-sdk-contracts@0.11.9
- @parity/product-sdk-tx@0.5.9

## 0.1.1

### Patch Changes

- @parity/product-sdk-contracts@0.11.8
- @parity/product-sdk-tx@0.5.8

## 0.1.0

### Minor Changes

- a413d28: Add schema-based attestation reads, writes, revocations, and Honour tally reads. Expose the package through `@parity/product-sdk/reputation`.

### Patch Changes

- @parity/product-sdk-contracts@0.11.7
- @parity/product-sdk-tx@0.5.7
