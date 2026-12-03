---
"@parity/product-sdk": minor
"@parity/product-sdk-descriptors": minor
"@parity/product-sdk-chain-client": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-cloud-storage": minor
"@parity/product-sdk-terminal": minor
"@parity/product-sdk-auth": minor
"@parity/product-sdk-errors": minor
"@parity/product-sdk-individuality": minor
"@parity/product-sdk-nfts": patch
"@parity/product-sdk-contracts": minor
---

**Network values now come from each network's signed Trinity stack, Polkadot is served, and Kusama is gone.**

- `@parity/product-sdk-descriptors` ships the signed stack copies of `polkadot`, `paseo-next-v2`, `previewnet` and `pcf-devnet`, verified at build. `./stacks` exports `ENVIRONMENTS`, the `Environment` type, `environmentOfGenesis`, and per environment `STACK_NAMES`, `STACK_GENESIS`, `STACK_BULLETIN_RPCS`, `STACK_TLDS` and `STACK_DOTNS`; `./stacks/signed` exports the signed copies as `trinity-stack generate` writes them. `@parity/product-sdk-host`, `@parity/product-sdk-terminal` and `@parity/product-sdk-individuality` now depend on `@parity/product-sdk-descriptors` and read these values from it at run time, so a descriptors release reaches them. The build fails when a chain's pinned genesis differs from its stack's. It adds `./polkadot-bulletin` and `./polkadot-individuality`, re-pins the previewnet chains after previewnet restarted from genesis, and removes `./kusama-asset-hub`.
- `getChainAPI("polkadot")` now connects, typed from Polkadot's own descriptors; reads that need a pallet Polkadot People does not run (`Game`, `Score`, `Airdrop`, `PeopleAirdrops`, `ProofOfInk`) no longer compile against it. **Breaking:** `"kusama"` is no longer an `Environment`, and `WellKnownChain` drops `kusamaRelay` and `kusamaAssetHub`.
- `BULLETIN_RPCS` lists every Bulletin endpoint of each stack, `polkadot` included. **Breaking:** `BULLETIN_RPCS.kusama` is removed.
- `CloudStorageNetworks` gains `polkadot`, and its genesis hashes come from the stacks.
- `DOTNS_ADDRESSES` is now keyed by network (`polkadot`, `paseo`, `previewnet`, `devnet`). The default `"pinned"` address source uses the set of the network whose Asset Hub genesis the runtime reports through `System.BlockHash(0)`, and fails with the new `UnknownNetwork` reason on any other chain unless every address is passed. **Breaking:** code reading `DOTNS_ADDRESSES.registry` now reads `DOTNS_ADDRESSES.<network>.registry`.
- **Breaking:** `TerminalNetwork` is now `{ stack }`: the `people`, `bulletin` and `assetHub` fields and `TerminalChain` are removed, and the terminal reads its chains and endpoints from the stack's descriptor. `TerminalNetworks` offers `paseo-next-v2`, `previewnet`, `pcf-devnet` and `polkadot`. The `network` option of the terminal and of `createAuthClient` also accepts a stack's `polkadotapp://stack` link, its `https://` descriptor URL or a `.json` descriptor file, and any other string fails listing the known names; the core runs only signed stacks, so a URL or file must be signed by a known stack. The terminal and auth now need Node 22.3 or later.
- `@parity/product-sdk-errors` exports `parseChainEntryError`. Individuality reads report a runtime entry the chain or its descriptors lack as `IndividualityChainEntryError`, carrying the entry, the SDK environment (`network`) and the chain spec name (`chainName`). NFT reads now recognise runtime API and call entries as well as storage.
- `createFakeContractRuntime` from `@parity/product-sdk-contracts/testing` takes a `genesisHash` option, answered by `api.query.System.BlockHash.getValue(0)`, so a test can run the pinned dotNS address source against the fake.
