---
"@parity/product-sdk-reputation": minor
"@parity/product-sdk": minor
---

**Read Honour scores and votes on People runtimes before and after individuality-community#299.**

`readHonour(chain, subjectIds, options)` reads the scores of up to 1000 subjects at one block, in order, and returns `{ at, scores }`. Each `HonourScore` holds `subjectId`, `score` and `votes`. On a runtime that keeps `Honour.Tally`, the score comes from `Tally` and `votes` is `null`. On a runtime that counts votes in `Honour.Counts` (individuality-community#299), where 0.3.0 fails, the score is `up - down - 1`, saturating at the bounds of an i32, as pallet-honour computes it, and `votes` is `{ up, down }`. Until pallet-honour has counted the votes of that upgrade, which it marks with storage version 2, the read fails with the new `ReputationUnavailableError`: at the block that sets the new code, and while its counting migration runs. Read again at a later block.

`readHonourTally`, `readHonourTallies` and `HonourTally` are deprecated for `readHonour`, and read both runtimes too. `hasStoredTally` keeps its meaning before the upgrade; after it, it says whether the subject has votes. `HonourTalliesChain` and `ReadHonourTallyOptions` are now deprecated aliases of `HonourChain` and the new `ReadHonourOptions`.

Breaking only for hand-built chain objects: `HonourChain` (and `HonourTalliesChain`) now asks for the raw polkadot-api 3 client (`raw.individuality` with `getUnsafeApi` and `rawQuery`) instead of a typed `individuality.query.Honour.Tally`. Code that passes a product-sdk chain client, or an object whose `raw.individuality` is a polkadot-api client, compiles and runs unchanged. An object that offers only the typed `Tally` read, as a test fake built for 0.3.0 might, no longer fits; cast to it, a read of any subject fails with `ReputationInputError`.
