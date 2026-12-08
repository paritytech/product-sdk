---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Read Honour up and down votes with the scores, at one block.**

`readHonour` reads the scores and the `Honour.Counts` up and down votes of many subjects at one block, and `readHonourCounts` reads the counts alone. `counts` is `null` on a People runtime without vote counts, and while a runtime upgrade may have left them incomplete: at the block that sets new code, and while a multi-block migration runs. `honourCountsMatchScore` checks a subject's counts against its score.
