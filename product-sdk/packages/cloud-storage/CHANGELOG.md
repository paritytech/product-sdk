# @parity/product-sdk-bulletin

## 0.14.5

### Patch Changes

- Updated dependencies [8eb036c]
- Updated dependencies [f86a094]
- Updated dependencies [a9b8cec]
- Updated dependencies [59800cd]
  - @parity/product-sdk-descriptors@0.19.0
  - @parity/product-sdk-host@0.39.0
  - @parity/product-sdk-chain-client@0.14.5
  - @parity/product-sdk-tx@0.5.18

## 0.14.4

### Patch Changes

- Updated dependencies [23b541c]
  - @parity/product-sdk-descriptors@0.18.0
  - @parity/product-sdk-chain-client@0.14.4
  - @parity/product-sdk-host@0.38.1
  - @parity/product-sdk-tx@0.5.17

## 0.14.3

### Patch Changes

- Updated dependencies [d696841]
  - @parity/product-sdk-host@0.38.0
  - @parity/product-sdk-chain-client@0.14.3
  - @parity/product-sdk-tx@0.5.16

## 0.14.2

### Patch Changes

- Updated dependencies [c4549a8]
- Updated dependencies [a491a41]
- Updated dependencies [e2e4762]
- Updated dependencies [89b0232]
  - @parity/product-sdk-descriptors@0.17.0
  - @parity/product-sdk-host@0.37.2
  - @parity/product-sdk-chain-client@0.14.2
  - @parity/product-sdk-tx@0.5.15

## 0.14.1

### Patch Changes

- Updated dependencies [f8afa6f]
  - @parity/product-sdk-descriptors@0.16.0
  - @parity/product-sdk-chain-client@0.14.1
  - @parity/product-sdk-host@0.37.1
  - @parity/product-sdk-tx@0.5.14

## 0.14.0

### Minor Changes

- 9a82d4a: **Network values now come from each network's signed Trinity stack, Polkadot is served, and Kusama is gone.**

  - `@parity/product-sdk-descriptors` ships the signed stack copies of `polkadot`, `paseo-next-v2`, `previewnet` and `pcf-devnet`, verified at build. `./stacks` exports `ENVIRONMENTS`, the `Environment` type, `environmentOfGenesis`, and per environment `STACK_NAMES`, `STACK_GENESIS`, `STACK_BULLETIN_RPCS`, `STACK_TLDS` and `STACK_DOTNS`; `./stacks/signed` exports the signed copies as `trinity-stack generate` writes them. `@parity/product-sdk-host`, `@parity/product-sdk-terminal`, `@parity/product-sdk-individuality` and `@parity/product-sdk` now depend on `@parity/product-sdk-descriptors` directly and read these values from it at run time, so a descriptors release updates them. Host, terminal and individuality therefore now install `@parity/product-sdk-descriptors` (about 5.7 MB download), while their bundles import only its small `./stacks` module. The build fails when a chain's pinned genesis differs from its stack's. It adds `./polkadot-bulletin` and `./polkadot-individuality`, re-pins the previewnet chains after previewnet restarted from genesis, and removes `./kusama-asset-hub`.
  - `getChainAPI("polkadot")` now connects, typed from Polkadot's own descriptors; reads that need a pallet Polkadot People does not run (`Game`, `Score`, `Airdrop`, `PeopleAirdrops`, `ProofOfInk`) no longer compile against it. **Breaking:** `getChainAPI()` without an argument is now typed as any environment's client (`AnyPresetClient`), so a read only some networks run (e.g. `Game`) needs `getChainAPI("paseo")` or another explicit network. **Breaking:** `"kusama"` is no longer an `Environment`.
  - `BULLETIN_RPCS` lists every Bulletin endpoint of each stack, `polkadot` included, in the stack's order, so `BULLETIN_RPCS.devnet[0]` is now `wss://bullet.sik.rocks`. **Breaking:** it is typed `Readonly<Record<Environment, readonly string[]>>`, so an indexed endpoint is `string | undefined` under `noUncheckedIndexedAccess`, and `BULLETIN_RPCS.kusama` is removed.
  - `CloudStorageNetworks` gains `polkadot`, and its genesis hashes come from the stacks.
  - `DOTNS_ADDRESSES` is now keyed by network (`polkadot`, `paseo`, `previewnet`, `devnet`). The default `"pinned"` address source uses the set of the network whose Asset Hub genesis the runtime reports through `System.BlockHash(0)`, and fails with the new `UnknownNetwork` reason on any other chain unless every address is passed. **Breaking:** code reading `DOTNS_ADDRESSES.registry` now reads `DOTNS_ADDRESSES.<network>.registry`, and the addresses are lowercase rather than EIP-55 checksummed.
  - **Breaking:** `TerminalNetwork` is now `{ stack }`: the `people`, `bulletin` and `assetHub` fields and `TerminalChain` are removed, and the terminal reads its chains and endpoints from the stack's descriptor. `TerminalNetworks` offers `paseo-next-v2`, `previewnet`, `pcf-devnet` and `polkadot`. The `network` option of the terminal and of `createAuthClient`, typed `TerminalNetworkOption`, also accepts a stack's `polkadotapp://stack` link, its `https://` descriptor URL or a `.json` descriptor file, and any other string fails listing the known names; the core runs only signed stacks, so a URL or file must be signed by a known stack. The terminal now depends on `@parity/trinity-stack`, and the terminal and auth now need Node 22.3 or later. A built-in name now fetches its stack's link at start, like a link does, and runs the shipped copy when the source is unreachable or serves nothing newer. **Breaking:** the default storage folder is now one per stack, `~/.polkadot-apps/<appId>/<stack>` (the known stack's name, or `stack-` and a hash of the stack id, as truapi-host-cli uses), and `defaultStorageDir(appId, network)` takes the network; a session in `~/.polkadot-apps/<appId>/core` moves into the `paseo-next-v2` folder on first start, so paseo-next-v2 users stay paired. An explicit `storageDir` is shared by every stack. `prepareDefaultStorageDir` and `resolveNetwork` are exported. `createAuthClient` resolves its network once per client and uses that stack's folder under `~/.polkadot-apps/<dappId>`.
  - `@parity/product-sdk-errors` exports `parseChainEntryError` and its `ChainEntryFailure` result. Individuality reads report a runtime entry the chain or its descriptors lack as `IndividualityChainEntryError`, carrying the entry, the SDK environment (`network`) and the chain spec name (`chainName`), typed `PeopleChainIdentity`; the message is now the SDK's own, with polkadot-api's error on `cause`. A constant read of a pallet the runtime lacks is reported the same way, with polkadot-api's `TypeError` on `cause.cause`. **Breaking for implementors:** a hand-built chain passed to `watchPlayer` must now also have `individuality.query.Game.Players`. NFT reads now recognise runtime API and call entries as well as storage, and the message for a missing one no longer blames a specific pallet.
  - `createFakeContractRuntime` from `@parity/product-sdk-contracts/testing` takes a `genesisHash` option, returned by `api.query.System.BlockHash.getValue(0)`, so a test can run the pinned dotNS address source against the fake.

### Patch Changes

- Updated dependencies [9a82d4a]
- Updated dependencies [23fc83a]
- Updated dependencies [f741b68]
- Updated dependencies [9a82d4a]
  - @parity/product-sdk-descriptors@0.15.0
  - @parity/product-sdk-chain-client@0.14.0
  - @parity/product-sdk-host@0.37.0
  - @parity/product-sdk-errors@0.3.0
  - @parity/product-sdk-tx@0.5.13

## 0.13.12

### Patch Changes

- Updated dependencies [e686f3f]
  - @parity/product-sdk-host@0.36.0
  - @parity/product-sdk-chain-client@0.13.12
  - @parity/product-sdk-tx@0.5.12

## 0.13.11

### Patch Changes

- Updated dependencies [73fbe82]
- Updated dependencies [73fbe82]
  - @parity/product-sdk-host@0.35.0
  - @parity/product-sdk-chain-client@0.13.11
  - @parity/product-sdk-tx@0.5.11

## 0.13.10

### Patch Changes

- Updated dependencies [705abbd]
- Updated dependencies [705abbd]
- Updated dependencies [705abbd]
  - @parity/product-sdk-chain-client@0.13.10
  - @parity/product-sdk-host@0.34.0
  - @parity/product-sdk-tx@0.5.10

## 0.13.9

### Patch Changes

- Updated dependencies [5dab257]
  - @parity/product-sdk-host@0.33.0
  - @parity/product-sdk-chain-client@0.13.9
  - @parity/product-sdk-tx@0.5.9

## 0.13.8

### Patch Changes

- Updated dependencies [a708cb6]
  - @parity/product-sdk-host@0.32.0
  - @parity/product-sdk-chain-client@0.13.8
  - @parity/product-sdk-tx@0.5.8

## 0.13.7

### Patch Changes

- Updated dependencies [a413d28]
- Updated dependencies [a413d28]
  - @parity/product-sdk-host@0.31.0
  - @parity/product-sdk-chain-client@0.13.7
  - @parity/product-sdk-tx@0.5.7

## 0.13.6

### Patch Changes

- Updated dependencies [f33ca4f]
- Updated dependencies [f33ca4f]
  - @parity/product-sdk-host@0.30.1
  - @parity/product-sdk-chain-client@0.13.6
  - @parity/product-sdk-tx@0.5.6

## 0.13.5

### Patch Changes

- Updated dependencies [f508532]
  - @parity/product-sdk-host@0.30.0
  - @parity/product-sdk-chain-client@0.13.5
  - @parity/product-sdk-tx@0.5.5

## 0.13.4

### Patch Changes

- Updated dependencies [e9bfd25]
  - @parity/product-sdk-host@0.29.0
  - @parity/product-sdk-chain-client@0.13.4
  - @parity/product-sdk-tx@0.5.4

## 0.13.3

### Patch Changes

- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
  - @parity/product-sdk-host@0.28.0
  - @parity/product-sdk-chain-client@0.13.3
  - @parity/product-sdk-tx@0.5.3

## 0.13.2

### Patch Changes

- Updated dependencies [c712386]
  - @parity/product-sdk-host@0.27.1
  - @parity/product-sdk-tx@0.5.2
  - @parity/product-sdk-chain-client@0.13.2

## 0.13.1

### Patch Changes

- d076015: Cloud storage uploads work on polkadot-api 3 again: `@parity/bulletin-sdk` moves to 0.5.0, which submits through `createSubmitAndWatch`, and `verifyStored` reads the hex `content_hash` polkadot-api 3 returns.
- Updated dependencies [d076015]
  - @parity/product-sdk-host@0.27.0
  - @parity/product-sdk-chain-client@0.13.1
  - @parity/product-sdk-tx@0.5.1

## 0.13.0

### Minor Changes

- dde3b0d: **Moves the SDK to polkadot-api 3.** Breaking for every caller that signs.

  PAPI 3 replaced the `PolkadotSigner` with a `TxCreator`, which receives one payload holding the call, every transaction extension, the pipeline version those extensions belong to, and the runtime metadata. Every signer the SDK builds or accepts is now a `CommonSignerTxCreator` from `@polkadot-api/signers-common`: `getProductAccountSigner` and `getLegacyAccountSigner` in host, `SignerManager.getSigner`, `seedToAccount` and the key manager in keys, `createDevSigner` in tx, the session, slot-account and allowance signers in terminal, and the signers `resolveSigner` returns in auth. `submitAndWatch`, `batchSubmitAndWatch` and contract calls take it unchanged. A PAPI transaction is now submitted with `createSubmitAndWatch` or `createAndSubmit`, fees are estimated with a creator such as `getFakeTxCreator(address)`, and the transaction events `signed` and `txBestBlocksState` are now `created`, `inBestBlock` and `notInBestBlock`. The `TxEvent` type in tx follows.

  `withAsPerson`, `withLiteAlias` and `withScoreParticipant` now wrap a `TxCreator`. They fill the standard extensions with the PAPI 3 enhancers, write their origin extension, and hand the inner signer the pipeline version that carries it, so the host is told the version the proof was built for instead of inferring one. This replaces the slot filling that worked around PAPI 2 only knowing pipeline version 0. A fee estimate through a wrapper is priced as a plain account transaction and never requests a proof.

  Host exports `createHostTxCreator`, also published as the transport-free subpath `@parity/product-sdk-host/tx-creator`, which terminal uses for the paired-phone signer. The `txExtVersion` signer option is now the version used when the transaction names none.

  Terminal moves to `@novasamatech/host-papp`, `statement-store` and `storage-adapter` 0.12.0, and host to `@novasamatech/host-api-wrapper` 0.12.0, the releases built for PAPI 3. `@novasamatech/statement-store` 0.12.0 still depends on `@novasamatech/sdk-statement` 0.6.0, which pulls a private copy of polkadot-api 2 into the install. The descriptors are regenerated with the PAPI 3 CLI.

  Cloud Storage keeps working with `@parity/bulletin-sdk` 0.3.0 through a shim that maps its `signSubmitAndWatch` onto `createSubmitAndWatch`, to be removed when a PAPI 3 build ships.

  The `paseo-asset-hub` and `previewnet-asset-hub` descriptors follow `next-asset-hub-paseo` 3004000, and `previewnet-asset-hub` takes the new genesis of the reset Previewnet Asset Hub. That runtime drops the `Result` wrapper from `ScarcityApi.metadata_batch` and `NftClaimsApi.preview_mints`, which now return their list directly and reject an oversized batch at decode (128 queries for `metadata_batch`, 32 for `preview_mints` on `next-asset-hub-paseo` 3004000). `NftsChain` and `NftsInstancesChain` follow, so a hand-built chain answers those calls with a bare list. `getInstanceDisplays` no longer re-chunks on a `TooLarge` refusal, and `previewClaim` sends one `preview_mints` call per 32 collections, the bound the runtime enforces.

  Every nfts read now holds the blocks it pins until it settles, through the optional `hodlBlock` that `BlockSource` gains and a PAPI client already has. A finalized block was unpinned as soon as a newer one was finalized, so a read that spanned that moment failed inside a container with "is not pinned", because the host serves no archive methods to fall back to.

### Patch Changes

- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
  - @parity/product-sdk-descriptors@0.14.0
  - @parity/product-sdk-host@0.26.0
  - @parity/product-sdk-logger@0.1.2
  - @parity/product-sdk-chain-client@0.13.0
  - @parity/product-sdk-tx@0.5.0

## 0.12.6

### Patch Changes

- Updated dependencies [a1e1f72]
  - @parity/product-sdk-host@0.25.0
  - @parity/product-sdk-chain-client@0.12.10
  - @parity/product-sdk-tx@0.4.13

## 0.12.5

### Patch Changes

- Updated dependencies [df6b2c0]
- Updated dependencies [df6b2c0]
- Updated dependencies [df6b2c0]
  - @parity/product-sdk-host@0.24.0
  - @parity/product-sdk-chain-client@0.12.9
  - @parity/product-sdk-tx@0.4.12

## 0.12.4

### Patch Changes

- Updated dependencies [41d7ee8]
- Updated dependencies [41d7ee8]
- Updated dependencies [41d7ee8]
  - @parity/product-sdk-chain-client@0.12.8
  - @parity/product-sdk-descriptors@0.13.0

## 0.12.3

### Patch Changes

- Updated dependencies [206f791]
  - @parity/product-sdk-host@0.23.0
  - @parity/product-sdk-chain-client@0.12.7
  - @parity/product-sdk-tx@0.4.11

## 0.12.2

### Patch Changes

- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
  - @parity/product-sdk-host@0.22.0
  - @parity/product-sdk-chain-client@0.12.6
  - @parity/product-sdk-tx@0.4.10

## 0.12.1

### Patch Changes

- Updated dependencies [8675e6c]
  - @parity/product-sdk-host@0.21.0
  - @parity/product-sdk-chain-client@0.12.5
  - @parity/product-sdk-tx@0.4.9

## 0.12.0

### Minor Changes

- a85b489: **Re-pin every drifting chain (#242), including five that were re-genesised.**

  The bundled descriptors addressed chains that no longer exist. Access is gated on the genesis
  hash, so a stale genesis fails at connection with `GenesisMismatchError` before any storage read.
  A stale `codeHash` only means decoding against an old metadata snapshot; a stale genesis means
  addressing a chain that is not there.

  | Chain                      | Old genesis        | New genesis        |
  | -------------------------- | ------------------ | ------------------ |
  | `paseo-individuality`      | `0x89a63b11…5440f` | `0x4a2b5b73…5ad48` |
  | `previewnet-individuality` | `0x34999c29…5d220` | `0xf720c28f…35218` |
  | `paseo-asset-hub`          | `0x23e730eb…a2ca6` | `0x4349b00e…`      |
  | `previewnet-asset-hub`     | `0x627f5441…29659` | `0xc27c8bf3…`      |
  | `previewnet-bulletin`      | `0x1144acd2…04e89` | `0xea9158d7…`      |

  `devnet-asset-hub`, `devnet-individuality`, `kusama-asset-hub`, `paseo-bulletin` and
  `polkadot-asset-hub` kept their genesis and took a fresh `codeHash` only. All eleven chains
  matched their live runtimes when this was cut; codeHash pins drift on their own schedule, tracked
  in #242.

  **Minor rather than patch, because surface is removed**, which on 0.x signals a breaking change.
  Check this before upgrading; a green `pnpm typecheck` here does not clear consumers.

  | Chain                      | Removed                                                 | Added                                                                                    |
  | -------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
  | `paseo-individuality`      | pallet `StorageInitialization`, `Score.Suffix` constant | pallets `NetworkSuffix`, `Parameters`, `AssetConversion`, `PoolAssets`, `PeopleAirdrops` |
  | `previewnet-individuality` | `Score.Suffix` constant                                 | pallet `NetworkSuffix`                                                                   |
  | `paseo-asset-hub`          | `AsRingAlias` transaction extension                     | pallet `NetworkSuffix`                                                                   |
  | `previewnet-asset-hub`     | none                                                    | pallet `NetworkSuffix`                                                                   |
  | `polkadot-asset-hub`       | none                                                    | pallet `Psm`                                                                             |

  Two consequences worth reading if you use the individuality surface.

  **The network suffix moved from a constant to storage on both individuality chains.** Neither
  publishes `Score.Suffix` any more, so `readScoreContext` and `readLiteSignUpRequirement` now take
  the `NetworkSuffixChain` overload and read it at a pinned block. A caller-supplied `tld` still wins
  where you pass one. Previewnet's own suffix changed with it, from `test` to `testnet`, so its
  `Score.score_context` moved from `0xa02ef8d9…` to `0x643d4ff6…`. Paseo's is unchanged at
  `0x99f1920e…`. If you derived a context from a hardcoded `test`, it no longer matches previewnet.

  **`paseo-individuality` gained `PeopleAirdrops`.** The airdrop read surface now has a chain that
  carries the pallet, where before only previewnet did.

  `@parity/product-sdk-cloud-storage` takes a minor because it now addresses a different chain:
  `CloudStorageNetworks.previewnet.genesisHash` restated the hash by hand and was pointing at a
  previewnet Bulletin that no longer exists. All three entries now read `.genesis` off the descriptor
  they already sit beside, so their declared type widens from the literal hash to `` `0x${string}` ``.
  Assignment is unaffected; only an annotation naming the literal breaks. Do the same with any hash
  you pinned yourself, since these chains are re-genesised periodically.

  `@parity/product-sdk-chain-client` needs no entry. It reads `.genesis` off the imported descriptor,
  so only its in-source tests restated the hashes, and its published output is unchanged.

### Patch Changes

- Updated dependencies [a85b489]
- Updated dependencies [a85b489]
  - @parity/product-sdk-descriptors@0.12.0
  - @parity/product-sdk-host@0.20.0
  - @parity/product-sdk-chain-client@0.12.4
  - @parity/product-sdk-tx@0.4.8

## 0.11.3

### Patch Changes

- Updated dependencies [5613196]
  - @parity/product-sdk-host@0.19.1
  - @parity/product-sdk-chain-client@0.12.3
  - @parity/product-sdk-tx@0.4.7

## 0.11.2

### Patch Changes

- Updated dependencies [d0260a1]
- Updated dependencies [d0260a1]
- Updated dependencies [d0260a1]
  - @parity/product-sdk-host@0.19.0
  - @parity/product-sdk-chain-client@0.12.2
  - @parity/product-sdk-tx@0.4.6

## 0.11.1

### Patch Changes

- Updated dependencies [84134e0]
- Updated dependencies [84134e0]
  - @parity/product-sdk-host@0.18.0
  - @parity/product-sdk-chain-client@0.12.1
  - @parity/product-sdk-tx@0.4.5

## 0.11.0

### Minor Changes

- 46e3592: **Re-add `previewnet` as a first-class environment.**

  Previewnet was dropped when its identity endpoints weren't secured for public use and its runtime matched paseo. Both have changed: the endpoints are secured, and previewnet now runs a Paseo runtime kept a step ahead of paseo-next-v2 (asset-hub `2000039` vs `2000036`, individuality `1000036` vs `1000032`), so products can build against upcoming runtime changes weeks early.

  - `@parity/product-sdk-descriptors` re-adds the `./previewnet-asset-hub`, `./previewnet-bulletin`, and `./previewnet-individuality` subpath exports, generated fresh against the live endpoints with real (non-zero) `codeHash` values so previewnet is covered by descriptor-drift detection like every other chain.
  - `@parity/product-sdk-chain-client` re-adds `"previewnet"` to the `Environment` union; `getChainAPI("previewnet")` resolves again, routing to the `previewnet.substrate.dev` endpoints for asset-hub, bulletin, and people (individuality).
  - `@parity/product-sdk-cloud-storage` re-adds the `previewnet` entry to `CloudStorageNetworks`.
  - `@parity/product-sdk-host` re-adds `BULLETIN_RPCS.previewnet`.

  Consumers on paseo or a production environment are unaffected; this is purely additive.

### Patch Changes

- Updated dependencies [46e3592]
- Updated dependencies [46e3592]
- Updated dependencies [46e3592]
- Updated dependencies [46e3592]
- Updated dependencies [46e3592]
- Updated dependencies [46e3592]
  - @parity/product-sdk-chain-client@0.12.0
  - @parity/product-sdk-host@0.17.0
  - @parity/product-sdk-descriptors@0.11.0
  - @parity/product-sdk-tx@0.4.4

## 0.10.2

### Patch Changes

- @parity/product-sdk-tx@0.4.3

## 0.10.1

### Patch Changes

- Updated dependencies [3655724]
- Updated dependencies [3655724]
- Updated dependencies [3655724]
- Updated dependencies [3655724]
- Updated dependencies [3655724]
  - @parity/product-sdk-host@0.16.0
  - @parity/product-sdk-descriptors@0.10.0
  - @parity/product-sdk-chain-client@0.11.0
  - @parity/product-sdk-tx@0.4.2

## 0.10.0

### Minor Changes

- 5ccab21: **Regenerate `paseo-bulletin` descriptors for the upcoming `v0.0.22-paseo` runtime (spec `1_000_022`).**

  Metadata was extracted offline from the `polkadot-bulletin-chain` `v0.0.22-paseo` release wasm (`papi add --wasm`) ahead of its deployment to Paseo Next v2, which currently runs spec `1_000_021`. Merge/publish this once the runtime upgrade is enacted on-chain.

  Runtime changes surfaced in the descriptors:

  - New `DataRenewal` pallet (`pallet_bulletin_data_renewal`, pallet index 42) — new tx/query/event API surface, hence the minor bump.
  - `renew`, `force_renew`, `enable_auto_renew` and `disable_auto_renew` **move off `TransactionStorage`** onto the new pallet. `CloudStorageClient.renew()` builds the old call via `@parity/bulletin-sdk`, so it will throw until that package is repointed at `DataRenewal.renew`.

  The pinned `codeHash` is pre-set to the release blob's blake2-256 (`0xabb9c076…`, matching what on-chain `:code` will hash to after the upgrade); `genesis` is unchanged.

### Patch Changes

- Updated dependencies [5ccab21]
  - @parity/product-sdk-descriptors@0.9.0
  - @parity/product-sdk-chain-client@0.10.0

## 0.9.1

### Patch Changes

- Updated dependencies [70c30f3]
  - @parity/product-sdk-host@0.15.1
  - @parity/product-sdk-chain-client@0.9.3
  - @parity/product-sdk-tx@0.4.1

## 0.9.0

### Minor Changes

- bffc04a: Bulletin allowance status read-back: `getBulletinAllowanceStatus`.

  New `getBulletinAllowanceStatus(api, slotAddress)` returns
  `Result<BulletinAllowanceStatus, CloudStorageAuthorizationError>`, composing
  the existing `checkAuthorization` quota read with a `System.Number`
  current-block read. `BulletinAllowanceStatus extends AuthorizationStatus` with
  the two derived fields every consumer re-computes by hand:
  `remainingBlocks` (`max(0, expiration - currentBlock)`) and `usable`.

  `usable` folds in every hard gate the chain enforces: the authorization must
  exist, be unexpired (`currentBlock < expiration`), **and** have quota left
  (`remainingTransactions > 0` and `remainingBytes > 0`). Expiry is not the only
  gate — the chain also rejects a store once the transaction or byte quota is
  exhausted. `usable === true` still does not guarantee a given store will fit:
  callers must size-check `remainingBytes` against their actual payload.

  Errors from either on-chain read propagate on the `err` channel.

### Patch Changes

- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
  - @parity/product-sdk-host@0.15.0
  - @parity/product-sdk-tx@0.4.0
  - @parity/product-sdk-chain-client@0.9.2

## 0.8.1

### Patch Changes

- Updated dependencies [8ab88ba]
  - @parity/product-sdk-host@0.14.1
  - @parity/product-sdk-chain-client@0.9.1
  - @parity/product-sdk-tx@0.3.2

## 0.8.0

### Minor Changes

- c3fccfa: **Breaking: remove the Summit Network (Web3 Summit) environment.**

  The Summit event is over and its chains are being decommissioned. Removes
  the `summit-asset-hub`, `summit-bulletin`, and `summit-individuality`
  descriptors, `"summit"` from `Environment` / `CloudStorageEnvironment`
  (`getChainAPI("summit")` and `CloudStorageClient.create({ environment:
"summit" })` no longer compile), the `CloudStorageNetworks.summit` preset,
  and `BULLETIN_RPCS.summit`. `paseo` and `devnet` are unaffected.

### Patch Changes

- Updated dependencies [c3fccfa]
- Updated dependencies [c3fccfa]
- Updated dependencies [c3fccfa]
  - @parity/product-sdk-descriptors@0.8.0
  - @parity/product-sdk-host@0.14.0
  - @parity/product-sdk-chain-client@0.9.0
  - @parity/product-sdk-tx@0.3.1

## 0.7.0

### Minor Changes

- cb0098f: **Add `devnet` — the public Paseo-testnet products devnet — as a new environment.**

  Adds `devnet-asset-hub`, `devnet-bulletin`, and `devnet-individuality` (the
  People chain) descriptors, generated against the community-run Paseo system
  chains (Asset Hub 1000, People 1004, Bulletin 1010), and wires `devnet`
  through the host Bulletin RPC list, the cloud-storage network preset, and
  `getChainAPI("devnet")`. Unlike `paseo` — which targets the Paseo Next v2
  deployment — `devnet` targets the long-lived public Paseo testnet. Purely
  additive — no existing environment, descriptor, or endpoint changes.

- cb0098f: Introduce an SDK-wide `Result` error model: fallible operations across the
  `@parity/product-sdk-*` packages now return a typed `Result<T, E>` instead of
  throwing, so consumers branch on `r.ok` and get typed errors on the `err`
  channel. See the `guides/migrating-to-result` migration guide.

  **New package — `@parity/result`:** a generic, domain-agnostic, zero-dependency
  leaf exporting `Result<T, E>` (`{ ok: true; value } | { ok: false; error }`),
  `ok()` / `err()`, `normalizeError(cause, ErrorClass)` (coerce a caught value to a
  typed error — the single error-normalization strategy, replacing ad-hoc `as`
  casts), `isErrorOf(e, ErrorClass)` (generic `instanceof` guard), and
  `unwrapOk` / `unwrapErr` (framework-agnostic test/script assertions). It carries
  no product-sdk specifics, so it can be embedded anywhere.

  **New package — `@parity/product-sdk-errors`:** a zero-dependency leaf holding
  the product-sdk-specific cross-package `SdkError` marker interface +
  `isSdkError(e)` guard. Every package's base error implements the marker (with a
  `source` string like `"tx"`), so `isSdkError(e)` recognizes any SDK-origin error
  without importing per-package classes. `@parity/product-sdk` re-exports `Result` /
  `ok` / `err` / `isErrorOf` from `@parity/result` and `SdkError` / `isSdkError`
  from `@parity/product-sdk-errors`.

  **Breaking — these now return `Result` instead of throwing:**

  - `@parity/product-sdk-tx`: `submitAndWatch`, `batchSubmitAndWatch` → `Result<TxResult, TxError>`; `ensureAccountMapped` → `Result<TxResult | null, TxError>` (`ok(null)` = already mapped); `extractTransaction` → `Result<SubmittableTransaction, TxDryRunError>` (sync). `TxAccountMappingError` now extends `TxError`.
  - `@parity/product-sdk-contracts`: `contract.<method>.tx` → `Result<TxResult, ContractError | TxError>`; `.prepare` → `Result<BatchableCall, ContractError>`; `withLiveContractAddresses` and `ContractManager.fromLive` / `fromLiveClient` → `Result<…, ContractError>`; `ensureContractAccountMapped` → `Result<TxResult | null, TxError>`. **`contract.<method>.query` is unchanged** — it keeps returning `QueryResult<T>`, since a dry-run revert is an expected outcome (a value), not an error.
  - `@parity/product-sdk-cloud-storage`: `queryBytes`, `queryJson`, `executeQuery`, `checkAuthorization`, `verifyStored` (`ok(null)` = not recorded at that block), `authorizeAccount`, and the equivalent `CloudStorageClient` read methods (`fetchBytes` / `fetchJson` / `checkAuthorization` / `verifyStored`). The `CloudStorageClient` methods that forward to the upstream client (`store`, `authorizePreimage`, `renew`, `estimateAuthorization`, and the `authorizeAccount` _method_) are unchanged.
  - `@parity/product-sdk-statement-store`: `StatementStoreClient.publish` and `ChannelStore.write` → `Result<void, StatementStoreError>` (were `Promise<boolean>`). The old boolean swallowed the failure reason into `false`; the `Result` now carries it (`StatementConnectionError`, `StatementDataTooLargeError`, `StatementSubmitError`). **Note:** a bare `if (result)` now always passes (a `Result` object is truthy) — audit call sites for `.ok`.
  - `@parity/product-sdk` umbrella: `createApp().cloudStorage.upload` / `fetch` now return `Result` (`computeCid` unchanged — pure).

  `@parity/product-sdk-host` and `@parity/product-sdk-signer` (whose public
  operations already returned `Result`) migrate onto the shared `@parity/result`
  package and adopt the `SdkError` marker from `@parity/product-sdk-errors`; no
  further API change.

  **Unchanged everywhere:** pure/sync helpers and factories, build-time codegen,
  lifecycle methods, and subscription APIs continue to throw or return their
  existing types — `Result` is reserved for fallible runtime operations.

### Patch Changes

- Updated dependencies [cb0098f]
- Updated dependencies [cb0098f]
- Updated dependencies [cb0098f]
  - @parity/product-sdk-descriptors@0.7.0
  - @parity/product-sdk-host@0.13.0
  - @parity/product-sdk-chain-client@0.8.0
  - @parity/result@0.2.0
  - @parity/product-sdk-errors@0.2.0
  - @parity/product-sdk-tx@0.3.0

## 0.6.7

### Patch Changes

- Updated dependencies [f81fc2b]
- Updated dependencies [f81fc2b]
- Updated dependencies [f81fc2b]
  - @parity/product-sdk-host@0.12.0
  - @parity/product-sdk-chain-client@0.7.7
  - @parity/product-sdk-tx@0.2.17

## 0.6.6

### Patch Changes

- Updated dependencies [ef14a41]
  - @parity/product-sdk-host@0.11.0
  - @parity/product-sdk-chain-client@0.7.6
  - @parity/product-sdk-tx@0.2.16

## 0.6.5

### Patch Changes

- 8dd1232: chore(deps): bump polkadot-api to 2.1.6

  Updates the `polkadot-api` catalog entry `^2.1.5` → `^2.1.6` (2.1.6 carries the
  double-notification fix). Every published package resolves `polkadot-api`
  through `catalog:`, so each one's published `dependencies` range moves to
  `^2.1.6`. There is no source change in any package — these are patch bumps to
  ship the new floor via the published `catalog:` resolution.

  Releases the catalog bump from #223, which was merged to `main` without a
  changeset.

- Updated dependencies [8dd1232]
  - @parity/product-sdk-chain-client@0.7.5
  - @parity/product-sdk-descriptors@0.6.2
  - @parity/product-sdk-host@0.10.3
  - @parity/product-sdk-tx@0.2.15

## 0.6.4

### Patch Changes

- Updated dependencies [c39332e]
  - @parity/product-sdk-host@0.10.2
  - @parity/product-sdk-chain-client@0.7.4
  - @parity/product-sdk-tx@0.2.14

## 0.6.3

### Patch Changes

- Updated dependencies [9ce5ab2]
  - @parity/product-sdk-host@0.10.1
  - @parity/product-sdk-chain-client@0.7.3
  - @parity/product-sdk-tx@0.2.13

## 0.6.2

### Patch Changes

- Updated dependencies [acb2228]
- Updated dependencies [acb2228]
  - @parity/product-sdk-host@0.10.0
  - @parity/product-sdk-chain-client@0.7.2
  - @parity/product-sdk-tx@0.2.12

## 0.6.1

### Patch Changes

- 2124e02: **`checkAuthorization` no longer logs at `error` level before throwing.**

  `checkAuthorization` previously emitted `log.error("checkAuthorization: query failed", …)` from its catch block before throwing `CloudStorageAuthorizationError`. That doubled the failure report: once to the logger (stderr by default) and once as the thrown error. Callers handling the throw — e.g. a pre-flight quota check wrapped in `.catch(() => null)` — still got a scary stderr line they had no way to suppress.

  The thrown `CloudStorageAuthorizationError` already carries the `address` and the underlying error as `cause`, so the log line was strictly redundant. Removed. Callers that want a log on the failure path can attach their own handler — the SDK now stays quiet on a throw, matching the convention used by the rest of the cloud-storage error paths.

  Added a regression test asserting that no `cloudStorage`-namespace error-level entry is emitted on the query-failure path.

- Updated dependencies [2124e02]
- Updated dependencies [2124e02]
- Updated dependencies [2124e02]
  - @parity/product-sdk-host@0.9.0
  - @parity/product-sdk-descriptors@0.6.1
  - @parity/product-sdk-chain-client@0.7.1
  - @parity/product-sdk-tx@0.2.11

## 0.6.0

### Minor Changes

- a2fd276: **Add the Summit Network (Web3 Summit) as a new environment.**

  Adds `summit-asset-hub`, `summit-bulletin`, and `summit-individuality`
  (the People chain) descriptors, and wires `summit` through the host
  Bulletin RPC list, the cloud-storage network preset, and
  `getChainAPI("summit")`. Purely additive — no existing environment,
  descriptor, or endpoint changes.

### Patch Changes

- Updated dependencies [a2fd276]
- Updated dependencies [a2fd276]
  - @parity/product-sdk-descriptors@0.6.0
  - @parity/product-sdk-host@0.8.0
  - @parity/product-sdk-chain-client@0.7.0
  - @parity/product-sdk-tx@0.2.10

## 0.5.5

### Patch Changes

- Updated dependencies [d4bc935]
  - @parity/product-sdk-host@0.7.1
  - @parity/product-sdk-chain-client@0.6.1
  - @parity/product-sdk-tx@0.2.9

## 0.5.4

### Patch Changes

- Updated dependencies [f6bdaaf]
- Updated dependencies [f6bdaaf]
  - @parity/product-sdk-chain-client@0.6.0
  - @parity/product-sdk-host@0.7.0
  - @parity/product-sdk-tx@0.2.8

## 0.5.3

### Patch Changes

- dc3a452: Bump shared catalog dependencies to their latest within range. Dependency-range updates only; no public API changes:

  - `polkadot-api` `^2.1.2` → `^2.1.5` (all packages listed)
  - `@polkadot-labs/hdkd-helpers` `^0.0.27` → `^0.0.30` (contracts, keys, tx)
  - `viem` `^2.46.2` → `^2.52.0` (contracts)
  - `@novasamatech/host-api` & `@novasamatech/host-api-wrapper` `^0.8.0` → `^0.8.3` (signer's optional deps; host/statement-store carry them as dev-only/unchanged peers)

- Updated dependencies [dc3a452]
- Updated dependencies [dc3a452]
  - @parity/product-sdk-host@0.6.1
  - @parity/product-sdk-chain-client@0.5.3
  - @parity/product-sdk-descriptors@0.5.2
  - @parity/product-sdk-tx@0.2.7

## 0.5.2

### Patch Changes

- Updated dependencies [551c1bb]
  - @parity/product-sdk-host@0.6.0
  - @parity/product-sdk-chain-client@0.5.2
  - @parity/product-sdk-tx@0.2.6

## 0.5.1

### Patch Changes

- Updated dependencies [30b798f]
  - @parity/product-sdk-descriptors@0.5.1
  - @parity/product-sdk-chain-client@0.5.1

## 0.5.0

### Minor Changes

- 7610e61: **Drop previewnet support.**

  Previewnet is no longer used. Removed across the workspace:

  - `@parity/product-sdk-descriptors` drops the `./previewnet-asset-hub`, `./previewnet-bulletin`, and `./previewnet-individuality` subpath exports.
  - `@parity/product-sdk-chain-client` removes `"previewnet"` from the `Environment` union; `getChainAPI("previewnet")` no longer compiles or resolves.
  - `@parity/product-sdk-cloud-storage` removes the `previewnet` entry from `CloudStorageNetworks`.
  - `@parity/product-sdk-host` removes `BULLETIN_RPCS.previewnet`.

  ### Migration

  Consumers using paseo (testnet) or one of the production environments are unaffected. Anyone importing a `previewnet-*` descriptor or referencing `Environment === "previewnet"` should drop the references — the underlying runtime is shared with paseo, so paseo is the direct replacement for testing.

  Pre-1.0 breaking change per `RELEASES.md`; ships as `minor`.

- 7610e61: Rename `@parity/product-sdk-bulletin` to `@parity/product-sdk-cloud-storage` and abstract the public surface away from chain-specific naming. The package is still backed by the Polkadot Bulletin Chain — the rename only affects user-facing types, methods, and configuration so callsites no longer need to know about the underlying implementation.

  ### Migration

  | Before                                 | After                               |
  | -------------------------------------- | ----------------------------------- |
  | `@parity/product-sdk-bulletin`         | `@parity/product-sdk-cloud-storage` |
  | `BulletinClient`                       | `CloudStorageClient`                |
  | `BulletinApi`                          | `CloudStorageApi`                   |
  | `BulletinChain` (preset record)        | `CloudStorageNetworks`              |
  | `BulletinNetwork` (interface)          | `CloudStorageNetwork`               |
  | `BulletinEnvironment`                  | `CloudStorageEnvironment`           |
  | `CreateBulletinClientOptions`          | `CreateCloudStorageClientOptions`   |
  | `ProductBulletinError`                 | `ProductCloudStorageError`          |
  | `Bulletin*Error` family (our errors)   | `CloudStorage*Error`                |
  | `app.bulletin`                         | `app.cloudStorage`                  |
  | `bulletin?:` config                    | `cloudStorage?:`                    |
  | `@parity/product-sdk/bulletin` subpath | `@parity/product-sdk/cloud-storage` |

  Upstream re-exports from `@parity/bulletin-sdk` (`AsyncBulletinClient`, `BulletinPreparer`, `MockBulletinClient`, `BulletinClientInterface`, `BulletinTypedApi`, `BulletinError`, `ErrorCode`) remain available on the public surface for power users.

  Chain-level identifiers (`chains.bulletin`, `@parity/product-sdk-descriptors/bulletin`, the `paseo` environment) keep their existing names — those packages are explicitly about the chain, not the storage abstraction.

### Patch Changes

- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
  - @parity/product-sdk-host@0.5.0
  - @parity/product-sdk-chain-client@0.5.0
  - @parity/product-sdk-descriptors@0.5.0
  - @parity/product-sdk-tx@0.2.5

## 0.4.2

### Patch Changes

- Updated dependencies [4c13257]
- Updated dependencies [4c13257]
  - @parity/product-sdk-descriptors@0.4.1
  - @parity/product-sdk-host@0.4.0
  - @parity/product-sdk-chain-client@0.4.2
  - @parity/product-sdk-tx@0.2.4

## 0.4.1

### Patch Changes

- Updated dependencies [bdeb144]
  - @parity/product-sdk-host@0.3.0
  - @parity/product-sdk-chain-client@0.4.1
  - @parity/product-sdk-tx@0.2.3

## 0.4.0

### Minor Changes

- 1cc3790: **Migrate the `paseo` preset to Paseo Next v2 endpoints and chain instances.**

  Paseo Next v1 is being shut down on 2026-05-20. Per the Paseo team, v2 is the successor — not a parallel network — so the `"paseo"` preset string keeps its name and now points at v2 chains. Consumers calling `getChainAPI("paseo")` get v2 with no code change.

  ### What changed

  - **`@parity/product-sdk-chain-client`**: `rpcs.paseo` swaps to the new endpoints (asset-hub-next, bulletin-next, people-next-system). The retired v1 mirrors (`sys.ibp.network/asset-hub-paseo`, `asset-hub-paseo-rpc.n.dwellir.com`, `paseo-bulletin-rpc.polkadot.io`, `paseo-people-next-rpc.polkadot.io`) are gone.
  - **`@parity/product-sdk-descriptors`**: every paseo subpackage (`paseo-asset-hub`, `paseo-bulletin`, `paseo-individuality`) regenerated against the live v2 RPC. Each descriptor's embedded `genesis` and `codeHash` reflect the v2 chain instance.
  - **`@parity/product-sdk-bulletin`**: `BulletinChain.paseo.genesisHash` literal updated to the v2 bulletin genesis.
  - **`@parity/product-sdk-host`**: `BULLETIN_RPCS.paseo` updated; `DEFAULT_BULLETIN_ENDPOINT` follows since it's `BULLETIN_RPCS.paseo[0]`.

  ### New endpoints

  | Chain                     | URL                                              | Genesis                                                              |
  | ------------------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
  | Asset Hub Next (1500)     | `wss://paseo-asset-hub-next-rpc.polkadot.io`     | `0x173cea9df45656cf612c8b8ece56e04e9a693c69cfaac47d3628dae735067af8` |
  | Bulletin Next (1501)      | `wss://paseo-bulletin-next-rpc.polkadot.io`      | `0x8cfe6717dc4becfda2e13c488a1e2061ff2dfee96e7d031157f72d36716c0a22` |
  | People Next System (1502) | `wss://paseo-people-next-system-rpc.polkadot.io` | `0x053e1a785bb0990b98768124d9609e963d9ca3558f5ac6e90a4297aaa0a0bd4b` |

  ### Breaking changes

  - Consumers that hardcoded any of the retired v1 RPC URLs must update them.
  - Consumers comparing genesis hashes (e.g. for chain-identity cache keys) will see different values for paseo asset-hub, bulletin, and individuality. The `paseo_asset_hub`, `paseo_bulletin`, and `paseo_individuality` descriptor objects each carry a new `.genesis` value, and `BulletinChain.paseo.genesisHash` is updated.
  - The `paseo-asset-hub` descriptor config switched from polkadot-api chain-spec resolution (`"chain": "paseo_asset_hub"`) to `wsUrl`-based resolution, since the chain spec registry doesn't yet know about v2. No consumer-visible impact — the resulting descriptor module exports the same `paseo_asset_hub` symbol with the same shape.

### Patch Changes

- Updated dependencies [1cc3790]
  - @parity/product-sdk-descriptors@0.4.0
  - @parity/product-sdk-chain-client@0.4.0
  - @parity/product-sdk-host@0.2.2
  - @parity/product-sdk-tx@0.2.2

## 0.3.0

### Minor Changes

- 5d81610: **Add previewnet environment support and split bulletin/individuality descriptors per environment.**

  Previewnet is a zombienet deployment running a Paseo runtime, replacing Paseo Next v1 as the priority test target. This release wires previewnet end-to-end across the SDK and, in the process, restructures bulletin and individuality descriptors to follow the same per-environment resolution pattern already used for asset-hub — so `descriptor.genesis` now matches the live chain instance the consumer connects to.

  ### What's new

  - **`getChainAPI("previewnet")`** routes to the zombienet endpoints at `previewnet.substrate.dev` for asset-hub, bulletin, and people (individuality).
  - **`BulletinChain.previewnet`** preset with the live previewnet bulletin genesis hash.
  - **`BULLETIN_RPCS.previewnet`** in `@parity/product-sdk-host` (additive).
  - **New descriptor packages**: `@parity/product-sdk-descriptors/previewnet-asset-hub`, `/paseo-bulletin`, `/previewnet-bulletin`, `/paseo-individuality`, `/previewnet-individuality`. Each embeds its own genesis hash and metadata blob.

  ### Breaking changes

  - **`@parity/product-sdk-descriptors`**: the shared `/bulletin` and `/individuality` exports are removed. Direct BYOD consumers must migrate:
    - `@parity/product-sdk-descriptors/bulletin` → `@parity/product-sdk-descriptors/paseo-bulletin` (or `/previewnet-bulletin`)
    - `@parity/product-sdk-descriptors/individuality` → `@parity/product-sdk-descriptors/paseo-individuality` (or `/previewnet-individuality`)
    - Named exports change correspondingly: `bulletin` → `paseo_bulletin`, `individuality` → `paseo_individuality`, etc.
  - **`@parity/product-sdk-chain-client`**: `PresetChains<E>` now resolves bulletin and individuality per environment. `ChainClientConfig.rpcs` requires a key for every environment the consumer supplies in `chains`. Consumers using `getChainAPI(env)` are unaffected at the call site — the typed return shape just becomes more precise.
  - **`@parity/product-sdk-bulletin`**: `BulletinNetwork.descriptor` is now `typeof paseo_bulletin | typeof previewnet_bulletin` (was a single type). The existing `BulletinChain.paseo.descriptor` continues to work; callers spreading `...BulletinChain.paseo` are unaffected.

  ### Why split the descriptors

  Bulletin and individuality run identical runtimes on paseo and previewnet today, but each environment is a separate chain deployment with its own genesis block. The previous shared-descriptor model exposed paseo's genesis hash regardless of the live chain — fine for SCALE encoding/decoding (PAPI validates runtime genesis from the live `chainHead`, not the descriptor), but misleading for any consumer using `descriptor.genesis` for chain identity (caching, telemetry, multi-chain dispatch). Per-environment descriptors keep the API surface honest and give us a clean separation point if the runtimes ever diverge.

  ### Endpoints wired

  | Chain                             | URL                                        |
  | --------------------------------- | ------------------------------------------ |
  | Previewnet Asset Hub              | `wss://previewnet.substrate.dev/asset-hub` |
  | Previewnet Bulletin               | `wss://previewnet.substrate.dev/bulletin`  |
  | Previewnet Individuality (People) | `wss://previewnet.substrate.dev/people`    |

  Statement-store routing requires no SDK changes — endpoints flow through the host container (configured in the mobile dev app builds), not our presets.

  ### Side fix

  The `paseo-individuality` descriptor regenerated against the live paseo people-next chain reflects the v1 → v2 redeploy: genesis is now `0xa22a2424...` (was `0xd01475...` in the stale shared descriptor). Consumers querying paseo people-next storage with the old descriptor would have seen schema-level decode mismatches against the v2 runtime.

### Patch Changes

- Updated dependencies [5d81610]
- Updated dependencies [5d81610]
  - @parity/product-sdk-host@0.2.1
  - @parity/product-sdk-descriptors@0.3.0
  - @parity/product-sdk-chain-client@0.3.0
  - @parity/product-sdk-tx@0.2.1

## 0.2.1

### Patch Changes

- 6fc8188: **Fix `checkAuthorization` returning incorrect `remainingTransactions` / `remainingBytes` after the upstream `AuthorizationExtent` rename.**

  `polkadot-bulletin-chain` PR #448 (`e543696`, 2026-04-30) reshaped the on-chain `AuthorizationExtent` struct: `transactions` and `bytes` are now **consumed counters**, and the granted allowance moved to new fields `transactions_allowance` / `bytes_allowance`. The bulletin SDK was still reading `auth.extent.transactions` and `auth.extent.bytes` directly as the remaining quota — meaning every consumer saw the _consumed_ value where it expected _remaining_, so a freshly-authorized account looked like it had `0` left and a fully-consumed one looked unlimited.

  ### What changed

  - `checkAuthorization` now computes `remaining = allowance − consumed` for both transactions and bytes, restoring the public `AuthorizationStatus` contract semantics.
  - Bulletin chain metadata regenerated against the new struct so `auth.extent.transactions_allowance` / `bytes_allowance` are typed at compile time. `@parity/product-sdk-descriptors` patch-bumps to ship the regenerated `bulletin.scale` blob and the matching generated TypeScript.

  No public API changes — `AuthorizationStatus.remainingTransactions` / `remainingBytes` keep the same names and semantics; the on-chain decode path is the only thing that moved.

- Updated dependencies [6fc8188]
  - @parity/product-sdk-descriptors@0.2.1
  - @parity/product-sdk-chain-client@0.2.1

## 0.2.0

### Minor Changes

- 646d591: **Bulletin: wrap `@parity/bulletin-sdk` for chunked uploads + on-chain verification.**

  `BulletinClient` now wraps upstream `AsyncBulletinClient`, gaining native chunking (>2 MiB), DAG-PB manifests, and progress events. Uploads sign and submit a `TransactionStorage.store` extrinsic; reads go through the host's preimage subscription (container-only, matching PR #26's stance — no public-gateway fetches); CID-on-chain verification is exposed via a new helper.

  ### Breaking changes — `@parity/product-sdk-bulletin`

  | Before                                                              | After                                                                                                  |
  | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
  | `BulletinClient.create("paseo")`                                    | `BulletinClient.create({ environment: "paseo", signer })` — signer is now required                     |
  | `BulletinClient.from(api)`                                          | `BulletinClient.from(inner, api)` — pass a pre-built `AsyncBulletinClient`                             |
  | `bulletin.upload(data, signer?)`                                    | `await bulletin.store(data).send()`                                                                    |
  | `bulletin.batchUpload([...])`                                       | Loop `for (const item of items) await bulletin.store(item.data).send()` (upstream has no batch helper) |
  | `result.kind === "preimage" \| "transaction"` (discriminated union) | `result: StoreResult` from upstream (`{ cid?, size, blockNumber?, extrinsicIndex?, chunks? }`)         |
  | `computeCid(data)` (sync)                                           | `await calculateCid(data)` (async — uses Web Crypto)                                                   |
  | `import { computeCid }`                                             | `import { calculateCid }` (re-exported from upstream)                                                  |

  ### New surface — `@parity/product-sdk-bulletin`

  - `BulletinClient.create({ environment, signer, config? })` — environment shorthand using built-in `BulletinChain` presets and our chain-client.
  - `BulletinClient.create({ genesisHash, descriptor, signer, config? })` — explicit form for custom networks.
  - `BulletinClient.store(data) → StoreBuilder` and the rest of upstream's fluent API (`.withChunkSize`, `.withCallback`, `.withCodec`, `.withManifest`, `.withWaitFor`).
  - `BulletinClient.fetchBytes(cid, options?)` / `BulletinClient.fetchJson(cid, options?)` — read CIDs through the host's preimage subscription. DAG-PB chunked content is reassembled transparently; pass `{ noReassemble: true }` to inspect the raw manifest.
  - `BulletinClient.verifyOnChain(cid, { block, index? })` — verify a CID was recorded in `TransactionStorage.Transactions` at a specific block. Pass `blockNumber` from a `store(...).send()` receipt for an O(1) check.
  - `BulletinClient.authorizeAccount` / `authorizePreimage` / `renew` / `estimateAuthorization` — direct passthroughs to upstream builders.
  - `createLazySigner(getSigner)` — build a `PolkadotSigner` whose underlying signer is resolved per-call. Lets the bulletin client be constructed before an account is selected, picks up account changes between calls, throws clearly on use when no signer is available.
  - `BulletinChain.paseo` — preset with genesis hash and descriptor.
  - `ProductBulletinError` — base class for read-side errors raised by this package (host availability / lookup timeout / lookup interrupted / CID format / authorization). Upstream `BulletinError` (with `code`, `retryable`, `recoveryHint`) covers upload-side failures.
  - Re-exports the upstream surface (`AsyncBulletinClient`, `BulletinPreparer`, `MockBulletinClient`, `calculateCid`, `parseCid`, `cidFromBytes`, `cidToBytes`, `convertCid`, `getContentHash`, `estimateAuthorization`, `WaitFor`, `TxStatus`, `ChunkStatus`, `ErrorCode`, etc.) so consumers don't need a separate `@parity/bulletin-sdk` import.

  ### Breaking changes — `@parity/product-sdk`

  - `BulletinApi.computeCid(data)` is now `Promise<string>` (was sync `string`). Upstream's `calculateCid` is async because it uses Web Crypto.
  - `BulletinApi.upload(data)` now requires a wallet to be connected and an account selected — uploads fail with a clear "no signer available" error otherwise. `createApp` wires a lazy signer via `SignerManager.getSigner()` so the bulletin client can still be constructed at startup.
  - `BulletinConfig.environment` narrowed from the chain-client `Environment` union to `BulletinEnvironment` (`"paseo"` only) — matches what `BulletinChain` actually has presets for.
  - Top-level `computeCid` re-export removed; `calculateCid` re-exported from `@parity/product-sdk-bulletin`.

  ### Migration

  - Connect a wallet and select an account before calling `app.bulletin.upload(...)`.
  - Replace `bulletin.upload(data)` call sites with `await bulletin.store(data).send()`; read `result.cid?.toString()` for the CID string. Handle the `undefined` case (chunked uploads with manifest disabled) explicitly.
  - Replace `computeCid(data)` with `await calculateCid(data)` (note: returns a `CID` object — call `.toString()` for the base32 string).
  - For BYOD setups, build an `AsyncBulletinClient` first (`new AsyncBulletinClient(api, signer, papiClient.submit, config?, onDestroy?)`) and pass it to `BulletinClient.from(inner, api)`.
  - Catch upstream `BulletinError` for upload/store failures (it carries `code` and `retryable`); catch `ProductBulletinError` (or its subclasses `BulletinHostUnavailableError` / `BulletinLookupTimeoutError` / `BulletinLookupInterruptedError` / `BulletinCidError` / `BulletinAuthorizationError`) for read-side failures.

- 646d591: **Bulletin: add `authorizeAccount` helper.**

  Adds a top-level `authorizeAccount` function and a matching `BulletinClient.authorizeAccount` class method for granting bulletin-storage authorizations to an account on chain. Pairs with the existing `checkAuthorization` pre-flight helper so consumers can both inspect and grant authorization without dropping to the upstream builder.

  ### New surface — `@parity/product-sdk-bulletin`

  - `authorizeAccount(api, options)` — top-level helper.
  - `BulletinClient.authorizeAccount(options)` — class-method form using the client's bound api.
  - `AuthorizeAccountOptions` — options type re-exported from `@parity/product-sdk-bulletin`.

  Pure addition; no breaking changes.

- 646d591: **Bump novasama 0.6 → 0.7 and polkadot-api 1.x → 2.x.**

  Aligns the workspace with the latest published `triangle-js-sdks` release line. novasama 0.7 crosses the `polkadot-api 1.x → 2.x` boundary, includes a structural rewrite of `@novasamatech/sdk-statement`'s subscription API, and renames the legacy-account methods on `AccountsProvider`. The PAPI peer-dep bump is itself a breaking change for any consumer pinning to PAPI 1.x.

  ### Catalog version changes

  | Package                          | Before    | After    |
  | -------------------------------- | --------- | -------- |
  | `polkadot-api`                   | `^1.23.3` | `^2.0.2` |
  | `@novasamatech/product-sdk`      | `^0.6.17` | `^0.7.5` |
  | `@novasamatech/sdk-statement`    | `^0.5.0`  | `^0.6.0` |
  | `@novasamatech/host-api`         | `^0.7.0`  | `^0.7.5` |
  | `@parity/host-api-test-sdk`      | `^0.6.0`  | `^0.7.3` |
  | `@polkadot-api/sdk-ink`          | `^0.6.2`  | `^0.7.0` |
  | `@polkadot-api/substrate-client` | `^0.5.0`  | `^0.7.0` |

  A `pnpm.overrides` entry pins `@polkadot-api/json-rpc-provider: ^0.2.0` to work around an upstream packaging bug in `@polkadot-api/json-rpc-provider-proxy@0.4.0` (declares its peer as a `devDependency`, lets the older `0.0.1` from `@substrate/connect`'s tree leak through).

  ### Breaking changes consumers will see

  #### `@parity/product-sdk-host`

  - **`HostStatementStore.subscribe` signature changed.** Was `subscribe(topics: Uint8Array[], callback: (statements: unknown[]) => void)`, now `subscribe(filter: StatementTopicFilter, callback: (page: StatementsPage) => void)`. Filter is structured (`{ matchAll: Topic[] } | { matchAny: Topic[] }`); callback receives pages of statements (`{ statements, isComplete }`) instead of raw arrays.
  - **`StatementProof` variants renamed.** Was `Sr25519 | Ed25519 | Secp256k1Ecdsa | EcdsaRecoverable`, now `Sr25519 | Ed25519 | Ecdsa | OnChain`. `Ecdsa` replaces `Secp256k1Ecdsa`; `EcdsaRecoverable` is gone; `OnChain` is new (chain-attestation-based proof referencing `{ who, blockHash, event }`).
  - **New exported types:** `StatementTopicFilter`, `StatementsPage`, `HostSubscription`.
  - **`AccountsProvider` method rename.** `getNonProductAccounts` → `getLegacyAccounts`, `getNonProductAccountSigner` → `getLegacyAccountSigner`. Public type updated.
  - **`JsonRpcProvider` import path** moved internally from `polkadot-api/ws-provider/web` (gone in PAPI 2.x) to `polkadot-api`. Consumers that imported it the same way should follow.

  #### `@parity/product-sdk-statement-store`

  - Subscription delivery is now page-based at the host boundary. The public `StatementClient.subscribe(callback, opts)` API is unchanged; the per-fire batch sizes may differ from the previous behavior.
  - No more `Secp256k1Ecdsa` / `EcdsaRecoverable` proofs reach `StatementClient` callers — code branching on those variants must handle `Ecdsa` / `OnChain` instead.

  #### `@parity/product-sdk-bulletin`

  - **`Binary.fromBytes` no longer needed.** PAPI 2.x's typed `tx` accepts `Uint8Array` directly. The `Binary` namespace itself dropped `fromBytes` — surface is now `{ toText, toHex, toOpaque, fromText, fromHex, fromOpaque }`. External code that called `Binary.fromBytes(...)` will break at runtime.

  #### Workspace-wide (PAPI 2.x)

  - **`polkadot-api/ws-provider/web` and `/node` subpaths are gone.** Consolidated into `polkadot-api/ws`. Imports targeting the old subpaths fail with `Cannot find module`.
  - **`Binary` namespace shape changed** — removed `fromBytes`, kept `fromText/fromHex/fromOpaque` and the `to*` counterparts.
  - **`JsonRpcProvider` callback shape.** `onMessage` now receives `JsonRpcMessage<any>` instead of `string`. `isResponse` and `isRequest` are now exported from `@polkadot-api/json-rpc-provider`.

  ### Bundle-size impact

  Net win across the board — no tree-shaking regression. Most packages shrank because PAPI 2.x dropped the WASM crypto path and novasama 0.7's accounts surface is leaner.

  | Entry                                                                        |     Bundled Δ |
  | ---------------------------------------------------------------------------- | ------------: |
  | `@parity/product-sdk-host`                                                   |          −11% |
  | `@parity/product-sdk-storage`                                                |          −11% |
  | `@parity/product-sdk-statement-store`                                        |          −11% |
  | `@parity/product-sdk-signer` (and `./wallet`)                                |          −10% |
  | `@parity/product-sdk-keys`                                                   |           −3% |
  | `@parity/product-sdk-tx`                                                     |           −3% |
  | `@parity/product-sdk-bulletin`, `chain-client`, `contracts`, `descriptors/*` | flat to −0.5% |

  Shake ratios held steady or improved across all entries.

  ### Verification

  - `pnpm install` clean, single `polkadot-api@2.0.2` and single `@polkadot-api/json-rpc-provider@0.2.0` in the tree.
  - `pnpm -r build` — all 24 workspace projects build (CJS + ESM + DTS).
  - `pnpm -r test` — 606 unit tests pass across 13 packages.
  - `pnpm test:e2e` — 57 pass, 3 skipped, 0 failed across all 9 demo apps. The 3 skipped tests are permission-rejection tests carrying `TODO(novasama-0.7-upgrade)` markers; novasama 0.7 caches the `TransactionSubmit` grant from initial connect rather than re-checking on each sign, and the test SDK's `revokePermission` no longer reaches the signing path. Re-enable when the test SDK and product-sdk converge on a per-sign permission contract.
  - `pnpm check` (biome) green.

  ### Migration notes for consumers

  1. **If you wrote against `HostStatementStore.subscribe`:** rewrite the call site to pass a `StatementTopicFilter` object and adapt your callback to `(page: StatementsPage) => void`. The page's `isComplete` flag tells you when the initial backfill has finished.
  2. **If you matched on `StatementProof.tag`:** replace `Secp256k1Ecdsa` and `EcdsaRecoverable` cases with `Ecdsa` and `OnChain`. The `OnChain` value shape is `{ who, blockHash, event }` — different from the `{ signature, signer }` shape of the others.
  3. **If you imported anything from `polkadot-api/ws-provider/web` or `/node`:** swap to `polkadot-api/ws`. For `JsonRpcProvider`, importing from top-level `polkadot-api` works cleanly.
  4. **If you used `Binary.fromBytes(data)` to wrap `Uint8Array`s for typed `tx` calls:** drop the wrapper — `Uint8Array` flows through directly.
  5. **If you called `accountsProvider.getNonProductAccounts()` or `getNonProductAccountSigner()`:** rename to `getLegacyAccounts()` and `getLegacyAccountSigner()`.

### Patch Changes

- Updated dependencies [646d591]
- Updated dependencies [646d591]
  - @parity/product-sdk-logger@0.1.1
  - @parity/product-sdk-chain-client@0.2.0
  - @parity/product-sdk-descriptors@0.2.0
  - @parity/product-sdk-host@0.2.0
  - @parity/product-sdk-tx@0.2.0

## 0.1.0

### Minor Changes

- 8a264a5: Initial release of Product SDK

  A unified SDK for building products on the Polkadot ecosystem.

### Patch Changes

- Updated dependencies [8a264a5]
  - @parity/product-sdk-chain-client@0.1.0
  - @parity/product-sdk-crypto@0.1.0
  - @parity/product-sdk-host@0.1.0
  - @parity/product-sdk-logger@0.1.0
  - @parity/product-sdk-tx@0.1.0
