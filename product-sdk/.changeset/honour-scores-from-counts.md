---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Read Honour scores on People runtimes that count votes.**

`readHonourTally` and `readHonourTallies` read the runtime at the read's block untyped, through the client's `raw.individuality`. On a runtime that keeps `Honour.Tally` they read it as before. On a runtime that counts votes in `Honour.Counts` and no longer keeps `Tally` (paritytech/individuality-community#299), where earlier releases fail, they derive each score as `up - down - 1`, saturating at the bounds of an i32, as pallet-honour does. Until pallet-honour has counted the votes of that upgrade, which it marks with storage version 2, the reads fail with the new `ReputationUnavailableError`: at the block that sets the new code, and while its counting migration runs.

`hasStoredTally` now says whether the chain holds an entry for the subject, a tally or vote counts. The old pallet never stores a tally of -1, while the new one keeps a subject's counts at -1 when it has as many up as down votes, so `hasStoredTally` can change at the upgrade without a vote.

`HonourChain` and `HonourTalliesChain` are now unions that also accept a chain client whose descriptors no longer list `Honour.Tally`. Code that extends them or reads `individuality.query.Honour.Tally` from them should use their 0.3.0 shapes, now exported as `HonourTypedChain` and `HonourTypedTalliesChain`. A client without `raw.individuality.getUnsafeApi` and `rawQuery`, or whose untyped api reports no metadata compatibility, still reads `Tally` typed.
