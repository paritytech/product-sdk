# @parity/product-sdk-cash-conversion

## 0.1.0

### Minor Changes

- f86a094: `@parity/product-sdk-cash-conversion` converts an asset on Asset Hub into CASH on People, and back. Every function that reads a chain takes the chain client `getChainAPI()` returns. `conversionNetwork` finds the network's stack from the Asset Hub that client is connected to, or reads a Trinity stack descriptor the caller passes, and reads from People the network it names an account under. The package keys every asset by its XCM `Location`, and asks Asset Hub with `readAssetFacts` whether an asset can be received and converted: sufficient, and pooled with the native. `chooseCashTransfer` reads which transfer moves CASH between the two chains from the runtimes' XCM trust, `priceNativeFeeIn` prices a dispatch fee in an asset, `readDeposit` reads what an account holds of an asset on Asset Hub, `quoteExactIn` and `quoteExactOut` ask a pool what an amount buys and what buys an amount, and `peopleAssetBalance` and `peopleNativeBalance` read holdings on People. `chooseRoute` decides, once at quote time, which tier converts an asset: the PSM when its pair is approved, open, of the same decimals as CASH, has headroom for the amount plus a margin and the amount clears its minimum, otherwise the pool fed with that asset; `encodeRoute` writes the chosen route in a form JSON takes, and `recordedRoute` reads a saved route back without consulting the chain. The conversion programs follow: `buildFundingProgram`, `buildPsmFundingProgram` with `buildPsmBatch`, `buildAssetFundingProgram` for any asset with a native pool, and `buildDirectFundingProgram` for the asset CASH is backed by, each with a fee estimator measured against the program itself (`estimateFundingProgramFees`, `estimatePsmBatchFees`, `estimateAssetProgramFees`, `estimateDirectProgramFees`, `estimateDestinationFeeCash`), and `dryRunFundingProgram` and `dryRunPsmBatch`, which run a program on both chains before it is paid for and refuse one that fails, traps assets or lands short. `findTrap` locates CASH a failed program left in People's traps under the account's own claim.

### Patch Changes

- Updated dependencies [8eb036c]
- Updated dependencies [f86a094]
  - @parity/product-sdk-descriptors@0.19.0
