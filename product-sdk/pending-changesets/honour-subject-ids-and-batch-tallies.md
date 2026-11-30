---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Compute Honour subject ids and read many Honour scores in one request.**

`honourSubjectId` hashes a subject, such as `{ tag: "Product", value: "chess.dot" }`, into the id the People chain keys scores by, `blake2b-256("honour/subject/product:" ++ name)`, normalizing the product name the way the host does before a vote. `readHonourTallies` reads the scores of many subject ids at one block in one storage request.
