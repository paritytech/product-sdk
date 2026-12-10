---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

`HonourSubject` covers three kinds of subject, matching the host's `honour.vote`:

- `{ tag: "DotNs", value: asProductId("chess.dot") }`: a product or a person by dotNS name. ID: `blake2b-256("honour/subject/dotns:" ++ name)`.
- `{ tag: "Tag", value: "rust" }`: a word anyone can vote on, shared by every product. ID: `blake2b-256("honour/subject/tag:" ++ tag)`.
- `{ tag: "Item", value: { scope: asProductId("market.dot"), id: "item-8f3a" } }`: something that belongs to a dotNS name, a product's or a person's. ID: `blake2b-256("honour/subject/item:" ++ scope ++ "/" ++ id)`.

The `Product` subject is replaced by `DotNs`, and its ID changes from the `honour/subject/product:` prefix to `honour/subject/dotns:`. `honourSubjectId` fails with `ReputationInputError` for a tag that is not 1 to 128 bytes of `a-z`, `0-9`, `-`, `_`, or an item ID that is not 1 to 128 bytes of `a-z`, `0-9`, `-`, `.`, `_`, `/`, since the host does not vote on such subjects.

On a stack with its own TLD, such as `paseo`, the host votes on a `.dot` name under that TLD, so a product there hashes `chess.paseo`, not `chess.dot`.
