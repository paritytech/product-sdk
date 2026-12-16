# @parity/product-sdk-errors

## 0.3.0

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

## 0.2.0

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
