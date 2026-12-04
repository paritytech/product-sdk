---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Compute Honour subject ids and read many Honour scores in one request.**

`honourSubjectId` hashes a subject, such as `{ tag: "Product", value: asProductId("chess.dot") }`, into the id the People chain keys scores by, `blake2b-256("honour/subject/product:" ++ id)`, and fails for a product id that is not trimmed and in lower case, the form the host votes on. `readHonourTallies` reads the scores of up to `MAX_HONOUR_TALLY_READ_IDS` (1000) subject ids at one block in one storage request.
