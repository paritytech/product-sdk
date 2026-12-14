# @parity/product-sdk-reputation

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
