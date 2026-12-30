# @parity/product-sdk-contracts

## 0.12.5

### Patch Changes

- Updated dependencies [8f46fac]
- Updated dependencies [1e4bb80]
- Updated dependencies [08b4939]
  - @parity/product-sdk-signer@0.18.3
  - @parity/product-sdk-keys@0.6.0
  - @parity/product-sdk-tx@0.5.18

## 0.12.4

### Patch Changes

- @parity/product-sdk-signer@0.18.2
- @parity/product-sdk-keys@0.5.17
- @parity/product-sdk-tx@0.5.17

## 0.12.3

### Patch Changes

- aa611e6: A contract call the SDK sizes from a dry-run no longer reverts on chain when it frees storage after charging for more. `.tx()` and `.prepare()` set `storage_deposit_limit` to the dry-run's `max_storage_deposit`, the most the call holds while it runs, where they used `storage_deposit`, the net charge once it ends. A dotNS `commit` and `register` built by the SDK both reverted for this reason. A `storageDepositLimit` passed in the options is still used as given.
  - @parity/product-sdk-signer@0.18.1
  - @parity/product-sdk-keys@0.5.16
  - @parity/product-sdk-tx@0.5.16

## 0.12.2

### Patch Changes

- Updated dependencies [114cb57]
  - @parity/product-sdk-signer@0.18.0
  - @parity/product-sdk-keys@0.5.15
  - @parity/product-sdk-tx@0.5.15

## 0.12.1

### Patch Changes

- @parity/product-sdk-signer@0.17.14
- @parity/product-sdk-keys@0.5.14
- @parity/product-sdk-tx@0.5.14

## 0.12.0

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
  - @parity/product-sdk-errors@0.3.0
  - @parity/product-sdk-signer@0.17.13
  - @parity/product-sdk-tx@0.5.13
  - @parity/product-sdk-keys@0.5.13

## 0.11.12

### Patch Changes

- @parity/product-sdk-signer@0.17.12
- @parity/product-sdk-keys@0.5.12
- @parity/product-sdk-tx@0.5.12

## 0.11.11

### Patch Changes

- @parity/product-sdk-signer@0.17.11
- @parity/product-sdk-keys@0.5.11
- @parity/product-sdk-tx@0.5.11

## 0.11.10

### Patch Changes

- @parity/product-sdk-signer@0.17.10
- @parity/product-sdk-keys@0.5.10
- @parity/product-sdk-tx@0.5.10

## 0.11.9

### Patch Changes

- @parity/product-sdk-signer@0.17.9
- @parity/product-sdk-keys@0.5.9
- @parity/product-sdk-tx@0.5.9

## 0.11.8

### Patch Changes

- @parity/product-sdk-signer@0.17.8
- @parity/product-sdk-keys@0.5.8
- @parity/product-sdk-tx@0.5.8

## 0.11.7

### Patch Changes

- @parity/product-sdk-signer@0.17.7
- @parity/product-sdk-keys@0.5.7
- @parity/product-sdk-tx@0.5.7

## 0.11.6

### Patch Changes

- @parity/product-sdk-signer@0.17.6
- @parity/product-sdk-keys@0.5.6
- @parity/product-sdk-tx@0.5.6

## 0.11.5

### Patch Changes

- @parity/product-sdk-signer@0.17.5
- @parity/product-sdk-keys@0.5.5
- @parity/product-sdk-tx@0.5.5

## 0.11.4

### Patch Changes

- @parity/product-sdk-signer@0.17.4
- @parity/product-sdk-keys@0.5.4
- @parity/product-sdk-tx@0.5.4

## 0.11.3

### Patch Changes

- @parity/product-sdk-signer@0.17.3
- @parity/product-sdk-keys@0.5.3
- @parity/product-sdk-tx@0.5.3

## 0.11.2

### Patch Changes

- c712386: Document the descriptor/client pairing precondition on `createContractRuntimeFromClient`. The descriptor is a type-only token with no runtime handle, so a descriptor for a different chain than the client is connected to cannot be caught at the cast and surfaces later as a cryptic call failure. The `@param` now states the caller must pass the descriptor whose genesis matches the client's chain, and the unavoidable cast carries a comment explaining why no runtime guard is possible here. Documentation only; no runtime change.
- Updated dependencies [c712386]
  - @parity/product-sdk-address@0.3.1
  - @parity/product-sdk-keys@0.5.2
  - @parity/product-sdk-signer@0.17.2
  - @parity/product-sdk-tx@0.5.2

## 0.11.1

### Patch Changes

- @parity/product-sdk-signer@0.17.1
- @parity/product-sdk-keys@0.5.1
- @parity/product-sdk-tx@0.5.1

## 0.11.0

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
  - @parity/product-sdk-logger@0.1.2
  - @parity/product-sdk-address@0.3.0
  - @parity/product-sdk-keys@0.5.0
  - @parity/product-sdk-signer@0.17.0
  - @parity/product-sdk-tx@0.5.0

## 0.10.14

### Patch Changes

- Updated dependencies [133451f]
  - @parity/product-sdk-signer@0.16.2

## 0.10.13

### Patch Changes

- @parity/product-sdk-signer@0.16.1
- @parity/product-sdk-keys@0.4.3
- @parity/product-sdk-tx@0.4.13

## 0.10.12

### Patch Changes

- Updated dependencies [df6b2c0]
  - @parity/product-sdk-signer@0.16.0
  - @parity/product-sdk-keys@0.4.2
  - @parity/product-sdk-tx@0.4.12

## 0.10.11

### Patch Changes

- @parity/product-sdk-signer@0.15.1
- @parity/product-sdk-keys@0.4.1
- @parity/product-sdk-tx@0.4.11

## 0.10.10

### Patch Changes

- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
  - @parity/product-sdk-keys@0.4.0
  - @parity/product-sdk-signer@0.15.0
  - @parity/product-sdk-tx@0.4.10

## 0.10.9

### Patch Changes

- @parity/product-sdk-signer@0.14.6
- @parity/product-sdk-keys@0.3.26
- @parity/product-sdk-tx@0.4.9

## 0.10.8

### Patch Changes

- @parity/product-sdk-signer@0.14.5
- @parity/product-sdk-keys@0.3.25
- @parity/product-sdk-tx@0.4.8

## 0.10.7

### Patch Changes

- @parity/product-sdk-signer@0.14.4
- @parity/product-sdk-keys@0.3.24
- @parity/product-sdk-tx@0.4.7

## 0.10.6

### Patch Changes

- @parity/product-sdk-signer@0.14.3
- @parity/product-sdk-keys@0.3.23
- @parity/product-sdk-tx@0.4.6

## 0.10.5

### Patch Changes

- @parity/product-sdk-signer@0.14.2
- @parity/product-sdk-keys@0.3.22
- @parity/product-sdk-tx@0.4.5

## 0.10.4

### Patch Changes

- Updated dependencies [46e3592]
  - @parity/product-sdk-signer@0.14.1
  - @parity/product-sdk-keys@0.3.21
  - @parity/product-sdk-tx@0.4.4

## 0.10.3

### Patch Changes

- Updated dependencies [f987fd7]
- Updated dependencies [f987fd7]
- Updated dependencies [f987fd7]
  - @parity/product-sdk-signer@0.14.0
  - @parity/product-sdk-address@0.2.0
  - @parity/product-sdk-keys@0.3.20
  - @parity/product-sdk-tx@0.4.3

## 0.10.2

### Patch Changes

- Updated dependencies [3655724]
- Updated dependencies [3655724]
- Updated dependencies [3655724]
  - @parity/product-sdk-signer@0.13.0
  - @parity/product-sdk-keys@0.3.19
  - @parity/product-sdk-tx@0.4.2

## 0.10.1

### Patch Changes

- @parity/product-sdk-signer@0.12.1
- @parity/product-sdk-keys@0.3.18
- @parity/product-sdk-tx@0.4.1

## 0.10.0

### Minor Changes

- bffc04a: Export the pallet-revive account-mapping read probe.

  New `isContractAccountMapped(runtime, address)` returns
  `Result<boolean, ContractError>` — the read-only half of
  `ensureContractAccountMapped`, extracted from its inline checker. It derives
  the H160 via `ss58ToH160` and reads `Revive.OriginalAccount`; no signer, no
  transaction, no wallet prompt, so it's safe for "is this account ready to make
  contract calls?" checks. `ensureContractAccountMapped` now reuses it
  internally (a failed probe still surfaces as `TxAccountMappingError`, with the
  `ContractError` attached on the cause chain).

- bffc04a: Validate the dry-run/tx origin before it reaches PAPI's `AccountId` codec.

  A non-SS58 origin — most commonly the account's H160 (`0x…`), since
  pallet-revive derives the H160 `msg.sender` _from_ the SS58 origin — used to
  fail deep inside the encode stack as a bare `Invalid checksum` with no hint
  about the cause. All three call paths now validate the resolved origin with
  `isValidSs58` and produce a new `ContractInvalidOriginError extends
ContractError` (message includes the rejected value, plus a "looks like an
  H160 — convert it with `h160ToSs58`" hint when applicable):

  - `.tx()` and `.prepare()` return it as `err(ContractInvalidOriginError)`;
  - `.query()` **throws** it (`QueryResult` has no error channel — the one
    deliberate asymmetry).

  Validation only — no auto-conversion, so the SDK never silently changes which
  account the caller believes is calling.

### Patch Changes

- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
  - @parity/product-sdk-signer@0.12.0
  - @parity/product-sdk-tx@0.4.0
  - @parity/product-sdk-keys@0.3.17

## 0.9.2

### Patch Changes

- Updated dependencies [8ab88ba]
  - @parity/product-sdk-signer@0.11.1
  - @parity/product-sdk-keys@0.3.16
  - @parity/product-sdk-tx@0.3.2

## 0.9.1

### Patch Changes

- Updated dependencies [c3fccfa]
  - @parity/product-sdk-signer@0.11.0
  - @parity/product-sdk-keys@0.3.15
  - @parity/product-sdk-tx@0.3.1

## 0.9.0

### Minor Changes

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

- cb0098f: **Ship dev-only test fakes under a new `/testing` subpath on each package.**

  Each package now exports a working in-memory fake of its interface from a
  dedicated `/testing` entry, so SDK-dependent app code can be unit-tested with no
  host container, chain, or wallet:

  - `@parity/product-sdk-local-storage/testing` — `createFakeHostLocalStorage`
  - `@parity/product-sdk-signer/testing` — `createFakeSignerProvider`, `fakeSignerAccount`
  - `@parity/product-sdk-statement-store/testing` — `createFakeStatementTransport`
  - `@parity/product-sdk-contracts/testing` — `createFakeContractRuntime`, `fakeDryRunResult`
  - `@parity/product-sdk-host/testing` — `createFakeTruApiClient`, `createFakeHost`, `setTruApiClient`
  - `@parity/product-sdk/testing` — `createFakeApp`, plus re-exports of the
    local-storage, signer, contracts, and host fakes

  The fakes are framework-agnostic, live behind separate build entries, and are
  absent from every package's main entry, so production bundles are unaffected.
  `@parity/product-sdk-host` additionally gains a module-level test seam
  (`setTruApiClient`, exposed only through `/testing`) that the host accessors
  consult before the sandbox client; it defaults to `null`, so production
  behavior is unchanged.

  See the new "Testing your app" guide in the docs for usage.

### Patch Changes

- Updated dependencies [cb0098f]
- Updated dependencies [cb0098f]
  - @parity/result@0.2.0
  - @parity/product-sdk-errors@0.2.0
  - @parity/product-sdk-tx@0.3.0
  - @parity/product-sdk-signer@0.10.0
  - @parity/product-sdk-keys@0.3.14

## 0.8.3

### Patch Changes

- Updated dependencies [f81fc2b]
- Updated dependencies [f81fc2b]
- Updated dependencies [f81fc2b]
  - @parity/product-sdk-signer@0.9.0
  - @parity/product-sdk-keys@0.3.13
  - @parity/product-sdk-tx@0.2.17

## 0.8.2

### Patch Changes

- @parity/product-sdk-signer@0.8.3
- @parity/product-sdk-keys@0.3.12
- @parity/product-sdk-tx@0.2.16

## 0.8.1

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
  - @parity/product-sdk-keys@0.3.11
  - @parity/product-sdk-signer@0.8.2
  - @parity/product-sdk-tx@0.2.15

## 0.8.0

### Minor Changes

- 0ce53f6: **Export `QUERY_FALLBACK_ORIGIN` — pallet-revive's keyless account used as the read-only query origin.**

  Other products (e.g. the playground CLI) pass an explicit `defaultOrigin` /
  `registryOrigin` for read-only registry dry-runs and were re-deriving
  pallet-revive's account (`PalletId(*b"py/reviv").into_account_truncating()` =
  `5EYCAe5ijiYfhaAUBd6H9WGRTsvwFFc7GnhQkiHvBYxdvpbV`) by mirroring the byte
  derivation. The SDK already computes this internally as its read-only fallback
  origin; it is now exported so consumers can import it instead of duplicating
  the derivation:

  ```ts
  import { QUERY_FALLBACK_ORIGIN } from "@parity/product-sdk-contracts";
  ```

  No behaviour change — only a new export.

## 0.7.7

### Patch Changes

- Updated dependencies [c39332e]
- Updated dependencies [c39332e]
  - @parity/product-sdk-signer@0.8.1
  - @parity/product-sdk-keys@0.3.10
  - @parity/product-sdk-tx@0.2.14

## 0.7.6

### Patch Changes

- Updated dependencies [9ce5ab2]
  - @parity/product-sdk-signer@0.8.0
  - @parity/product-sdk-keys@0.3.9
  - @parity/product-sdk-tx@0.2.13

## 0.7.5

### Patch Changes

- Updated dependencies [acb2228]
- Updated dependencies [acb2228]
- Updated dependencies [acb2228]
  - @parity/product-sdk-signer@0.7.0
  - @parity/product-sdk-keys@0.3.8
  - @parity/product-sdk-tx@0.2.12

## 0.7.4

### Patch Changes

- Updated dependencies [2124e02]
  - @parity/product-sdk-signer@0.6.4
  - @parity/product-sdk-keys@0.3.7
  - @parity/product-sdk-tx@0.2.11

## 0.7.3

### Patch Changes

- @parity/product-sdk-signer@0.6.3
- @parity/product-sdk-keys@0.3.6
- @parity/product-sdk-tx@0.2.10

## 0.7.2

### Patch Changes

- Updated dependencies [d4bc935]
  - @parity/product-sdk-signer@0.6.2
  - @parity/product-sdk-keys@0.3.5
  - @parity/product-sdk-tx@0.2.9

## 0.7.1

### Patch Changes

- @parity/product-sdk-signer@0.6.1
- @parity/product-sdk-keys@0.3.4
- @parity/product-sdk-tx@0.2.8

## 0.7.0

### Minor Changes

- dc3a452: **Support the flattened `cdm.json` manifest shape and add live CDM registry address resolution.**

  `cdm.json` is no longer bucketed by target hash. The manifest is now flat:

  ```jsonc
  {
    "registry": "0x…",
    "dependencies": { "@org/contract-name": "latest" },
    "contracts": {
      "@org/contract-name": {
        "version": 6,
        "address": "0x…",
        "abi": [
          /* … */
        ]
      }
    }
  }
  ```

  - `CdmJson` loses `targets` and the per-target `dependencies` / `contracts` buckets; `dependencies` and `contracts` are now keyed directly by library name, with an optional top-level `registry` address.
  - `ContractManagerOptions.targetHash` and the `CdmJsonTarget` type are removed. `ContractManager` resolves contracts directly from the flat `contracts` map.
  - `ContractNotFoundError` no longer carries a `targetHash`.
  - New `ContractManager.fromLive(...)` / `fromLiveClient(...)` and the standalone `withLiveContractAddresses(...)` helper strictly resolve installed contract addresses from the live CDM registry (ABIs still come from the installed snapshot). `"latest"` dependencies resolve the registry's latest address; pinned numeric dependencies resolve the installed version's address. Backed by the new `LiveContractResolutionOptions` type and `ContractLiveAddressResolutionError`.
  - New exported type alias `CdmJsonDependencyVersion`.

### Patch Changes

- dc3a452: Bump shared catalog dependencies to their latest within range. Dependency-range updates only; no public API changes:

  - `polkadot-api` `^2.1.2` → `^2.1.5` (all packages listed)
  - `@polkadot-labs/hdkd-helpers` `^0.0.27` → `^0.0.30` (contracts, keys, tx)
  - `viem` `^2.46.2` → `^2.52.0` (contracts)
  - `@novasamatech/host-api` & `@novasamatech/host-api-wrapper` `^0.8.0` → `^0.8.3` (signer's optional deps; host/statement-store carry them as dev-only/unchanged peers)

- Updated dependencies [dc3a452]
- Updated dependencies [dc3a452]
- Updated dependencies [dc3a452]
  - @parity/product-sdk-signer@0.6.0
  - @parity/product-sdk-keys@0.3.3
  - @parity/product-sdk-tx@0.2.7

## 0.6.2

### Patch Changes

- Updated dependencies [551c1bb]
  - @parity/product-sdk-signer@0.5.0
  - @parity/product-sdk-keys@0.3.2
  - @parity/product-sdk-tx@0.2.6

## 0.6.1

### Patch Changes

- 2498950: **Use the pallet-revive account as the read-only query fallback origin.**

  The contracts runtime API requires an origin, so contract query dry-runs need one even when no wallet is connected. Previously this fell back to the `//Alice` dev account, which is misleading and tied query behavior to a dev seed.

  It now falls back to pallet-revive's own pallet account, mirroring `Pallet::<T>::account_id()` (`PalletId(*b"py/reviv").into_account_truncating()`). The 32-byte AccountId is the PalletId `TYPE_ID` (`b"modl"`) followed by the id (`b"py/reviv"`), zero padded, which SS58-encodes to `5EYCAe5ijiYfhaAUBd6H9WGRTsvwFFc7GnhQkiHvBYxdvpbV`. The address is derived from those bytes in code rather than hardcoded, so it stays verifiably in sync with the runtime definition.

## 0.6.0

### Minor Changes

- 7610e61: Default contract `.query()` and `.tx()` / `.prepare()` sizing dry-runs to best-block, with per-call `at` overrides on all three.

  **Default changed**: existing `.query()` callers without an explicit `at` option now read best-block state (was `finalized`, via PAPI's default). Pass `{ at: "finalized" }` per call or set the factory default to keep the old behavior.

  `createContractRuntime` and `createContractRuntimeFromClient` now accept `{ at }`,
  defaulting to `"best"` so reads observe the same state as transactions resolved
  at best-block. `QueryOptions.at`, `TxOptions.at`, and `PrepareOptions.at` each
  override the runtime default per call, accepting `"best"`, `"finalized"`, or a
  block hash. `TxOptions.at` / `PrepareOptions.at` is a no-op when both `gasLimit`
  and `storageDepositLimit` are supplied (the dry-run is skipped entirely).

  ```ts
  const runtime = createContractRuntimeFromClient(
    client.raw.assetHub,
    paseo_asset_hub,
    { at: "best" }
  );

  await counter.getCount.query(); // best-block (default)
  await counter.getCount.query({ at: "finalized" }); // finalized override
  await counter.getCount.query({ at: blockHash }); // pin to a block

  await counter.increment.tx({ at: "finalized" }); // size the dry-run against finalized
  await counter.increment.prepare({ at: blockHash }); // pin the batched call's sizing dry-run
  ```

### Patch Changes

- 7610e61: Treat the `REVERT` flag on a dispatched-OK `ReviveApi.call` as a revert rather than a successful return.

  Adds `ContractRevertedError` (a `ContractError` subclass) and a `ContractRevertInfo` tagged-enum value surfaced on `QueryResult.value` when a contract reverts via the REVERT flag. The discriminant is intentionally distinct from `pallet-revive`'s bare `{ type: "ContractReverted" }` dispatch-error variant, which is the other path that can populate `QueryResult.value` on failure.

  Revert payloads are decoded with viem when an ABI is present (standard and ABI-defined errors), surfacing `errorName` and `args` alongside the raw `data` hex.

- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
- Updated dependencies [7610e61]
  - @parity/product-sdk-signer@0.4.0
  - @parity/product-sdk-keys@0.3.1
  - @parity/product-sdk-tx@0.2.5

## 0.5.1

### Patch Changes

- Updated dependencies [4c13257]
- Updated dependencies [4c13257]
  - @parity/product-sdk-keys@0.3.0
  - @parity/product-sdk-signer@0.3.0
  - @parity/product-sdk-tx@0.2.4

## 0.5.0

### Minor Changes

- bdeb144: **Surface the failure payload on `QueryResult.value`.**

  A failed contract query used to return `{ success: false, value: undefined, gasRequired: undefined }` — callers had no way to tell _why_ the dry-run failed. Was the contract reverting? Was the caller account unmapped? Did the call decode at all? Diagnosing it meant reaching past the SDK with manual storage probes, even though the runtime had already reported the reason on the way back.

  `QueryResult<T>` is now a discriminated union:

  ```ts
  type QueryResult<T> =
    | { success: true; value: T; gasRequired: Weight }
    | { success: false; value: unknown; gasRequired?: Weight };
  ```

  - **Success branch** — `gasRequired` is now guaranteed non-optional (was `Weight | undefined`).
  - **Failure branch** — `value` carries the dispatch-error payload `pallet-revive` returned. Typically narrows as a tagged enum (`{ type: "Module", value: ... }`, `{ type: "ContractReverted" }`, `{ type: "AccountNotMapped" }` — see the Revive pallet error variants). `gasRequired` stays populated when the runtime reported a weight; it's optional because some failure modes don't carry one.

  ### Breaking changes

  Type-level only. Runtime behavior on the success path is unchanged.

  - Reading `.value` without first narrowing on `.success` now produces a TypeScript error — the failure branch widens it to `unknown`. The old type let this compile, but `.value` was `undefined` at runtime on failure, so any read outside an `if (success)` branch was already a latent bug.
  - Constructing a `QueryResult<T>` literal in user code (mocks, tests) now requires `gasRequired` on the success branch.
  - `QueryResult` is a `type` alias, not an `interface` — declaration merging no longer works.

  ### Migration

  If your code reads `r.value` without first checking `if (r.success)`, add the narrowing. Code that was already narrowing keeps working unchanged.

  ```ts
  // Before — compiled, but `r.value` was `undefined` at runtime on failure:
  const r = await contract.query.foo();
  processResponse(r.value);

  // After:
  const r = await contract.query.foo();
  if (r.success) {
    processResponse(r.value);
  } else {
    // r.value is `unknown` — narrow on the dispatch-error shape:
    if (
      typeof r.value === "object" &&
      r.value !== null &&
      "type" in r.value &&
      r.value.type === "ContractReverted"
    ) {
      handleRevert();
    } else {
      handleOtherFailure(r.value);
    }
  }
  ```

### Patch Changes

- @parity/product-sdk-signer@0.2.4
- @parity/product-sdk-keys@0.2.3
- @parity/product-sdk-tx@0.2.3

## 0.4.0

### Minor Changes

- 1cc3790: **Contracts: migrate to `pallet-revive` direct + viem ABI codec; drop `@polkadot-api/sdk-ink`.**

  Drops `@polkadot-api/sdk-ink` for PolkaVM contracts built with `cargo pvm-contract`. Extrinsics + storage go through PAPI's typed API; the `ReviveApi.call` dry-run is routed through `client.getUnsafeApi()` to absorb descriptor-vs-chain compat-token drift.

  ### New surface

  - `createContractRuntimeFromClient(client, descriptor)` — production factory; routes dry-run through the unsafe API.
  - `createContractRuntime(typedApi)` — test factory using the typed API end-to-end.
  - `ContractManager.fromClient(cdm, client, descriptor, options)` + `ContractManager.getRuntime()`.
  - `ensureContractAccountMapped(runtime, address, signer, options?)` — idempotent app-boot helper for the SS58 ↔ H160 mapping `pallet-revive` requires.
  - `ContractDryRunFailedError` — thrown by `.tx()` when the pre-flight dry-run fails, before signing.
  - `/pvm` subpath: `parsePvmContractAbi`, `loadPvmContractAbi`, `loadPvmContractCode`, `loadPvmContractArtifacts`.
  - `/codegen` subpath: `ContractTypeInput`, `resolveContractTypeInputs`, `generateContractTypes`.
  - `.prepare()` on every contract method returns a `BatchableCall` consumable by `batchSubmitAndWatch` from `@parity/product-sdk-tx`.

  ### Breaking changes

  - `@polkadot-api/sdk-ink` and its exports (`createInkSdk`, `InkSdk`, ink!-flavoured types) are removed. Consumers migrate via `createContractRuntime(typedApi)` or `ContractManager.fromClient(cdm, client, descriptor)`.
  - `ReviveCallTx` / `ReviveTypedApi` use `HexString` for `dest` and `Uint8Array` for `data` (PAPI 2.x). Class-based `FixedSizeBinary<20>` / `Binary` are no longer accepted.
  - Codegen output for Solidity `bytes` and `bytesN` aligns with PAPI 2.x: `bytes → HexString`, `bytesN → SizedHex<N>` (was `Binary` / `FixedSizeBinary<N>`). Re-run `cdm install` after upgrading to regenerate user-facing types.
  - Node-only loaders + build-time codegen live on the `/pvm` and `/codegen` subpaths and are not re-exported from the main entry — keeps `fs`/`path`/`os` dynamic imports out of browser bundles that only need `ContractManager`.

  ### Bundle impact

  Consumer ship-size drops from ~750 KB gzip (with `@polkadot-api/sdk-ink`) to ~73 KB gzip — about a 90% reduction for downstream consumers.

### Patch Changes

- @parity/product-sdk-signer@0.2.3
- @parity/product-sdk-keys@0.2.2
- @parity/product-sdk-tx@0.2.2

## 0.2.2

### Patch Changes

- Updated dependencies [5d81610]
  - @parity/product-sdk-signer@0.2.2
  - @parity/product-sdk-keys@0.2.1
  - @parity/product-sdk-tx@0.2.1

## 0.2.1

### Patch Changes

- 6fc8188: **Add `.prepare()` for batching contract calls.**

  Each method on a `Contract<C>` handle now exposes a `.prepare()` companion to `.tx()` that returns a `BatchableCall` consumable by `batchSubmitAndWatch` from `@parity/product-sdk-tx`. Lets consumers group multiple contract calls (or contract calls mixed with other transactions on the same chain) into a single atomic `Utility.batch_all` extrinsic.

  ```ts
  import { batchSubmitAndWatch } from "@parity/product-sdk-tx";

  const a = contract.transfer.prepare(addr1, 100n);
  const b = contract.transfer.prepare(addr2, 200n);
  await batchSubmitAndWatch([a, b], api, signer);
  ```

  `PrepareOptions` is a subset of `TxOptions` — accepts `origin`, `value`, `gasLimit`, `storageDepositLimit`. Signer and submission lifecycle options (`signer`, `waitFor`, `timeoutMs`, `mortalityPeriod`, `onStatus`) are intentionally absent — those belong to the batch submission, not the individual prepared call.

  `prepare()` doesn't require a signer: the resolved origin is used purely for dry-run gas estimation, and the batch submission's signer replaces it as the dispatched origin at submission time.

  Ports the `polkadot-apps` commit `4b60d19` ("feat(contracts): add `.prepare()` for batching contract calls") that never made it into this monorepo.

  ### New surface

  - `Contract<C>[K]["prepare"]` method on every wrapped ABI function.
  - `PrepareOptions` interface — re-exported from `index.ts`.
  - `BatchableCall` re-exported from `@parity/product-sdk-tx` through `index.ts` (single source of truth, matches the source).

  ### Type fix

  - `CdmJsonContract.metadataCid` is now **optional**. Real-world cdm.json files (e.g. `paritytech/playground-cli/cdm.json`) often omit it, and the runtime never reads it — only `version`, `address`, and `abi` are load-bearing for `getContract()`. This unblocks consumers whose cdm.json doesn't include a metadata CID.

  Pure addition; no breaking changes.

- Updated dependencies [6fc8188]
  - @parity/product-sdk-signer@0.2.1

## 0.2.0

### Minor Changes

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
  - @parity/product-sdk-keys@0.2.0
  - @parity/product-sdk-signer@0.2.0
  - @parity/product-sdk-tx@0.2.0

## 0.1.0

### Minor Changes

- 8a264a5: Initial release of Product SDK

  A unified SDK for building products on the Polkadot ecosystem.

### Patch Changes

- Updated dependencies [8a264a5]
  - @parity/product-sdk-keys@0.1.0
  - @parity/product-sdk-logger@0.1.0
  - @parity/product-sdk-signer@0.1.0
  - @parity/product-sdk-tx@0.1.0
