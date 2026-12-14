---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Read Honour up and down votes with the scores, at one block.**

`readHonour` reads the scores and the `Honour.Counts` up and down votes of many subjects at one block, and `readHonourCounts` reads the counts alone. On a runtime that counts votes, the scores are derived from the same counts. On a runtime that keeps `Honour.Tally`, the scores come from `Tally` and `counts` is `null` unless it keeps counted `Counts` too. While pallet-honour counts the votes of an upgrade, `readHonour` fails with `ReputationUnavailableError`, and `readHonourCounts` answers `counts: null`.
