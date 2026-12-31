# @parity/product-sdk-auth

## 0.8.2

### Patch Changes

- Updated dependencies [1e4bb80]
- Updated dependencies [59800cd]
  - @parity/product-sdk-keys@0.6.0
  - @parity/product-sdk-terminal@0.19.0
  - @parity/product-sdk-tx@0.5.18

## 0.8.1

### Patch Changes

- @parity/product-sdk-terminal@0.18.1
- @parity/product-sdk-keys@0.5.17
- @parity/product-sdk-tx@0.5.17

## 0.8.0

### Minor Changes

- d696841: **Pair with a truapi 0.34.0 host.** `@parity/truapi` moves from `^0.33.0` to `^0.34.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `4bc9188c850e3b8c` to `8a3547dc87865cf2`, so the schema a product speaks no longer matches a host still on 0.33.0. Every host surface has to move in the same window.

  Text takes four more styles, `HeadlineMedium`, `HeadlineSmall`, `TitleExtraLarge` and `TitleLarge`, and `validateFace` accepts them.

  - `isInsideContainer` is true inside an iframe or with an injected `__HOST_API_TRANSPORT__`; `__HOST_API_PORT__` and `__HOST_WEBVIEW_MARK__` no longer count.
  - `registerRoom` takes truapi 0.34's room: its `icon` is an `ImageSource` and its `config` has no `reportSeen`, since the host reports `Seen` itself when the product keeps the messages.
  - Signing requests no longer carry `contacts`.
  - The terminal adapter hands the core the stack as a build config (`*.build.json`, version 1) and its descriptor, with the reserved-values policy inside the config.
  - On a stack whose TLD isn't `dot` (Paseo), a `.dot` product id is the stack's `<name>.<tld>` product: its product accounts are new addresses to fund, and data stored under the `.dot` id is not read. The terminal adapter and auth client resolve a `.dot` `appId` or `productId` this way.

### Patch Changes

- Updated dependencies [d696841]
  - @parity/product-sdk-terminal@0.18.0
  - @parity/product-sdk-keys@0.5.16
  - @parity/product-sdk-tx@0.5.16

## 0.7.2

### Patch Changes

- @parity/product-sdk-terminal@0.17.2
- @parity/product-sdk-keys@0.5.15
- @parity/product-sdk-tx@0.5.15

## 0.7.1

### Patch Changes

- @parity/product-sdk-terminal@0.17.1
- @parity/product-sdk-keys@0.5.14
- @parity/product-sdk-tx@0.5.14

## 0.7.0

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
  - @parity/product-sdk-terminal@0.17.0
  - @parity/product-sdk-tx@0.5.13
  - @parity/product-sdk-keys@0.5.13

## 0.6.2

### Patch Changes

- Updated dependencies [e686f3f]
  - @parity/product-sdk-terminal@0.16.0
  - @parity/product-sdk-keys@0.5.12
  - @parity/product-sdk-tx@0.5.12

## 0.6.1

### Patch Changes

- Updated dependencies [73fbe82]
  - @parity/product-sdk-terminal@0.15.0
  - @parity/product-sdk-keys@0.5.11
  - @parity/product-sdk-tx@0.5.11

## 0.6.0

### Minor Changes

- 705abbd: **The terminal now runs the truapi core instead of `@novasamatech/host-papp`.**

  The core handles pairing, the session, allowances and signing. It is the same Rust core every Polkadot host runs, started here in a Node worker thread through `@parity/truapi-host/node`.

  **What users and data see**

  - **Users pair once more.** Sessions from the earlier backend are not read. Auth's `clearLocalAppStorage` removes their `<appsDir>/<dappId>_*` files; terminal-only users can delete `~/.polkadot-apps/<appId>_*.json`.
  - **Product addresses and entropy are unchanged for lowercase product ids.** The core lowercases and NFC-normalises `productId` before deriving, so `"My-App.dot"` now gives the account and entropy of `"my-app.dot"`.
  - **`appId` must be a dotNS id** (ending in `.dot`, `.paseo` or `.testnet`) or `localhost`. The core refuses any other id.
  - **`storageDir` is now the app's own directory.** It defaults to `~/.polkadot-apps/<appId>/`; the session lives in `core/` and the product's storage in `product/`. It is no longer a parent directory shared by several apps, so do not point two apps at the same `storageDir`.
  - **Requires Node ≥22.** Do not bundle the package into one file: the core's worker and WASM load from files beside it.

  **`@parity/product-sdk-terminal` API**

  - `createTerminalAdapter` is now `async`. The adapter is no longer a `PappAdapter`: `sso`, `sessions` and `allowance` are gone. Pair with `login()` in place of `sso.authenticate()`, and read the session from `session` and `onAuthStateChange`. The adapter has `appId`, `storageDir`, `runtime`, `session`, `authState`, `onAuthStateChange`, `login`, `logout`, `client` and `destroy`. `storageDir` is always set. `logout` resolves once the wallet has been told, and rejects when it could not be reached within 30 s. `destroy` lets the core finish open operations, for up to 30 s, before it closes the chain connections.
  - `TerminalAdapterOptions.endpoints` is replaced by `network`. `hostMetadata` is `{ name?, version?, icon? }`. There are new `requestTimeoutMs`, `logLevel` and `approvals` options.
  - Signers and helpers take the adapter instead of a `UserSession`: `createSessionSigner`, `createSessionSignerForAccount`, `deriveProductPublicKey`, `deriveEntropy`, `getStatementStoreProver` and `requestResourceAllocation`.
  - `deriveEntropy(adapter, productId, key)` now returns a `Promise<Uint8Array>`.
  - `getStatementStoreProver(adapter, productId?)` has no `sessionId` parameter, and returns an async `StatementStoreProver`.
  - `deriveProductPublicKey(adapter, ref)` has no `options` parameter.
  - `sessionRootPublicKey` takes a `TerminalSession`.
  - A lapsed session allowance fails signing with `AllowanceExpiredError`, naming `statementStore` or `bulletin`. A PGAS or AutoSigning allowance failure is a plain error, fixed by `requestResourceAllocation`.
  - `requestResourceAllocation(adapter, resources, { productId? })` returns one outcome per resource: `"Allocated"`, `"Rejected"` or `"NotAvailable"`. It has no `onExisting` option, because the core increases an existing allowance.
  - New: `submitPreimage`, `submitStatement`, `defaultStorageDir`, `approveAll`, and the types `LoginOptions`, `TerminalSession`, `TerminalApprovalRequest`, `TerminalApprovals`, `TerminalChain`, `TerminalNetwork`, `TerminalNetworkName`, `TerminalStack`, `AllocationOutcome`, `Statement`, `SignedStatement`, `StatementProof`, `StatementStoreProver` and `AuthState`.
  - `StatementStoreNetworks` is replaced by `TerminalNetworks`, keyed by network. Each carries the network's signed Trinity stack and the genesis hash and endpoint of its People, Bulletin and Asset Hub chains. Only `"paseo-next-v2"` is defined; `previewnet` is gone.
  - Removed:
    - `waitForSessions`, `getProductSubtreePublicKey`, `ProductSubtreeOptions` and `INCOMPLETE_SESSION_MESSAGE`.
    - `getBulletinSigner`, `hasBulletinAllowance`, `hasStatementStoreAllowance`, `ensureSlotAccountSigner`, `createSlotAccountSigner`, `getCachedAllocation` and `sendResourceAllocation`. Use `submitPreimage`, `getStatementStoreProver` and `requestResourceAllocation`; the allowance keys stay in the core.
    - `createNodeStorageAdapter`, `isBenignTeardownError`, `SS_STABLE_STAGE_ENDPOINTS` and `StatementStoreEnvironment`.
    - `AllowanceError`, `ApAllocationOutcome`, `OnExistingAllowancePolicy`, `RequestResourceAllocationOptions`, and the re-exported host-papp types (`PappAdapter`, `UserSession`, `PairingStatus` and the rest).
    - The `./host` and `./testing` subpaths.

  **`@parity/product-sdk-auth` API**

  - `AuthConfig.peopleEndpoints` is replaced by `network`. There are new `storageDir` and `approvals` options.
  - `AuthConfig.productId` must be a dotNS id. The client acts as it for every call, and keeps its session under `dappId`.
  - `SessionHandle` now has `adapter` and `session` in place of `userSession`. `ResolvedSigner.userSession` is now `session`.
  - `LoginHandle.authPromise` is now `session`, and `LogoutHandle.session` is removed.
  - `requestAllocation(handle, resources?)` takes the `SessionHandle` and has no `onExisting` argument.
  - The re-exported `createSessionSigner`, `deriveProductPublicKey` and `sessionRootPublicKey` take what the terminal's do: the adapter, or a `TerminalSession` for `sessionRootPublicKey`.
  - `requestResourceAllocation(adapter, productId, resources?)` takes the adapter, and returns the string outcomes above.
  - The Bulletin resource tag is `BulletinAllowance` (it was `BulletInAllowance`).
  - `LoginStatus` has no `pending` step.
  - `clearLocalAppStorage` removes only the session's `core/` and `product/` folders in `storageDir`, plus the old `<dappId>_*` files.
  - `INCOMPLETE_SESSION_MESSAGE` and `OnExistingAllowancePolicy` are removed.

### Patch Changes

- Updated dependencies [705abbd]
  - @parity/product-sdk-terminal@0.14.0
  - @parity/product-sdk-keys@0.5.10
  - @parity/product-sdk-tx@0.5.10

## 0.5.9

### Patch Changes

- @parity/product-sdk-terminal@0.13.9
- @parity/product-sdk-keys@0.5.9
- @parity/product-sdk-tx@0.5.9

## 0.5.8

### Patch Changes

- @parity/product-sdk-terminal@0.13.8
- @parity/product-sdk-keys@0.5.8
- @parity/product-sdk-tx@0.5.8

## 0.5.7

### Patch Changes

- @parity/product-sdk-terminal@0.13.7
- @parity/product-sdk-keys@0.5.7
- @parity/product-sdk-tx@0.5.7

## 0.5.6

### Patch Changes

- @parity/product-sdk-terminal@0.13.6
- @parity/product-sdk-keys@0.5.6
- @parity/product-sdk-tx@0.5.6

## 0.5.5

### Patch Changes

- @parity/product-sdk-terminal@0.13.5
- @parity/product-sdk-keys@0.5.5
- @parity/product-sdk-tx@0.5.5

## 0.5.4

### Patch Changes

- @parity/product-sdk-terminal@0.13.4
- @parity/product-sdk-keys@0.5.4
- @parity/product-sdk-tx@0.5.4

## 0.5.3

### Patch Changes

- @parity/product-sdk-terminal@0.13.3
- @parity/product-sdk-keys@0.5.3
- @parity/product-sdk-tx@0.5.3

## 0.5.2

### Patch Changes

- c712386: Terminal adapter cleanup no longer swallows failures silently. The six `adapter.destroy().catch(() => {})` sites now route through a `destroyQuietly` helper that logs the failure at debug via `@parity/product-sdk-logger` (matching how sibling packages log), so a WebSocket that fails to tear down leaves a trace instead of a silent resource leak. The caller's flow is still never failed by a cleanup error.
- Updated dependencies [c712386]
- Updated dependencies [c712386]
  - @parity/product-sdk-address@0.3.1
  - @parity/product-sdk-keys@0.5.2
  - @parity/product-sdk-terminal@0.13.2
  - @parity/product-sdk-tx@0.5.2

## 0.5.1

### Patch Changes

- @parity/product-sdk-terminal@0.13.1
- @parity/product-sdk-keys@0.5.1
- @parity/product-sdk-tx@0.5.1

## 0.5.0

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
  - @parity/product-sdk-address@0.3.0
  - @parity/product-sdk-keys@0.5.0
  - @parity/product-sdk-terminal@0.13.0
  - @parity/product-sdk-tx@0.5.0

## 0.4.4

### Patch Changes

- Updated dependencies [133451f]
  - @parity/product-sdk-terminal@0.12.0

## 0.4.3

### Patch Changes

- @parity/product-sdk-keys@0.4.3
- @parity/product-sdk-terminal@0.11.1
- @parity/product-sdk-tx@0.4.13

## 0.4.2

### Patch Changes

- Updated dependencies [df6b2c0]
  - @parity/product-sdk-terminal@0.11.0
  - @parity/product-sdk-keys@0.4.2
  - @parity/product-sdk-tx@0.4.12

## 0.4.1

### Patch Changes

- @parity/product-sdk-keys@0.4.1
- @parity/product-sdk-terminal@0.10.1
- @parity/product-sdk-tx@0.4.11

## 0.4.0

### Minor Changes

- a0fcb48: **Product accounts derive the RFC-0022 way.** The previous derivation predated RFC-0022 and matched no shipping host, so every product-account address the SDK produced was wrong. It failed closed: the wallet resolves an account selector rather than a key, so it signed as the correct account, but the wrong key drove the nonce lookup and everything else PAPI computes around the signature, and it is the address `packages/auth` displayed.

  A product account sits at `//product//{productId}/{derivationIndex}`. The two `//product//{productId}` junctions are **hard**. Hard junctions cannot be reproduced from a public key, so the old approach — three soft junctions from `session.rootAccountId` — could not have been right for any host. The subtree public key must come from the Account Holder.

  Canonical implementation is `host_logic/product_account.rs` in host-rust-core, mirrored by Android `DerivationPaths.kt` and iOS `DerivationIndex32.swift`. `packages/keys/src/product-account.test.ts` now pins the derivation against the host's own cross-host vector from `truapi-server/tests/wasm_crypto_vectors.rs`, rather than against fixtures generated from our own implementation.

  **Every product-account address changes.** Anything keyed to an address this SDK derived before — funds, allowances, statement-store entries, on-chain registrations — belongs to an account no host will sign for and is stranded. Check before upgrading.

  **Breaking API changes:**

  - `deriveProductAccountPublicKey(productSubtreePublicKey, derivationIndex)` replaces `(parentPublicKey, productId, derivationIndex)`. The index is now a tagged `DerivationIndex` (`{ tag: "Index", value }` or `{ tag: "Raw", value }`), matching the host's own selector.
  - `createChainCode` is **removed**. It encoded junctions that are now hard, and the SDK never derives a hard junction from a public key.
  - `createSessionSigner`, `createSessionSignerForAccount` and `deriveProductPublicKey` return promises. Add `await`.
  - All three, plus the new `getProductSubtreePublicKey`, take an optional trailing `ProductSubtreeOptions` (`{ appId?, storageDir? }`) to relocate the cache.

  **The first derivation per product costs one round trip to the paired wallet.** `session.getProductSubtree(productId)` is consent-free, so it raises no dialog, but it does need the phone reachable. The result is cached in memory and on disk (`{appId}_ProductSubtrees.json`, mode 0600, keyed by session and product), so only a cold cache reaches the wallet. Pass `ProductAccountRef.publicKey` to skip the fetch entirely, or call `getProductSubtreePublicKey` up front to warm the cache before going offline.

  There is deliberately no fallback to the old derivation, or to the wallet's selected account, when the fetch fails: both produce a valid signature over the wrong address, which is the defect being fixed.

  **New in `@parity/product-sdk-utils`:** `derivationIndexBytes(index)` and the `DerivationIndex` type — the RFC-0022 32-byte selector expansion, now shared instead of written once per package. `@parity/product-sdk-individuality`'s `contextSuffixBytes` delegates to it, and is unchanged for callers: same `ContextSuffix` type, same `ProductIndividualityError`, same message text.

  Requires `@novasamatech/host-papp` 0.10.0 or later for `getProductSubtree`.

### Patch Changes

- Updated dependencies [a0fcb48]
  - @parity/product-sdk-keys@0.4.0
  - @parity/product-sdk-terminal@0.10.0
  - @parity/product-sdk-tx@0.4.10

## 0.3.1

### Patch Changes

- @parity/product-sdk-keys@0.3.26
- @parity/product-sdk-terminal@0.9.1
- @parity/product-sdk-tx@0.4.9

## 0.3.0

### Minor Changes

- a85b489: **Pair with a 0.9.0+ host.** `@novasamatech/host-papp` and its three lockstep siblings move from `^0.8.9` to `0.10.0`.

  The old caret admitted only `>=0.8.9 <0.9.0`. host-papp 0.9.0 changed the pairing envelope from P-256 / AES-GCM to X25519 / ChaCha20-Poly1305 and shrank the encryption keys from 65 bytes to 32, and the handshake codec is fixed-width SCALE, so an SDK on the old pin could not complete a handshake. Both shipping mobile hosts moved to the new envelope in mid-August 2026, so this has been broken in the field since then.

  **Existing paired sessions are invalidated. Users re-pair once.** The persisted session storage key moved `SsoSessionsV3` → `SsoSessionsV4`, so sessions written by an earlier CLI run are not read. `UserSecretsV2_<sessionId>.json` files are left behind but cause no errors, and the `DeviceIdentity` blob is unaffected. Same shape of break as the 0.8.7-1 bump.

  **The on-disk allowance cache is versioned 1 → 2 and stale files are dropped.** Its entries belong to sessions that can no longer exist, and two fields changed shape, so a v1 file is discarded rather than half-read. The first allocation after upgrading is one extra round trip.

  **Breaking, for anyone importing these types directly:**

  - `AllocatableResource` — `SmartContractAllowance`'s payload is now a tagged `{ tag: "Index"; value: number } | { tag: "Raw"; value: Uint8Array }` instead of a bare `number`.
  - `ApAllocationOutcome` — `AutoSigning` drops `productDerivationSecret` and gains `ringVrfDomainEntropy`.
  - `CachedAllocation` — `SmartContractAllowance.dest` is a string (`"Index::7"`, `"Raw::0x…"`), and the `AutoSigning` entry carries `ringVrfDomainEntropy`.

  `ProductAccountRef` is unchanged: the SDK still takes a plain `derivationIndex` and emits the `Index` variant for you.

  **Not taking 0.10.1 or newer.** They raise their `polkadot-api` floor to `>=3` and this workspace is on PAPI 2. 0.10.0 is wire-identical to 0.10.2 for pairing, handshake, signing and resource allocation, so nothing is lost by holding here. A `polkadot-api` override keeps host-papp's open `>=2` range from pulling a second PAPI copy into the graph.

  **This restores pairing, not phone-paired signing.** Product-account derivation in `@parity/product-sdk-keys` predates RFC-0022 and does not match any current host, so a signature still carries the wrong address. That is a separate, pre-existing defect, tracked on its own.

### Patch Changes

- Updated dependencies [a85b489]
- Updated dependencies [a85b489]
- Updated dependencies [a85b489]
  - @parity/product-sdk-terminal@0.9.0
  - @parity/product-sdk-keys@0.3.25
  - @parity/product-sdk-tx@0.4.8

## 0.2.10

### Patch Changes

- @parity/product-sdk-keys@0.3.24
- @parity/product-sdk-terminal@0.8.2
- @parity/product-sdk-tx@0.4.7

## 0.2.9

### Patch Changes

- Updated dependencies [d0260a1]
  - @parity/product-sdk-terminal@0.8.1
  - @parity/product-sdk-keys@0.3.23
  - @parity/product-sdk-tx@0.4.6

## 0.2.8

### Patch Changes

- Updated dependencies [84134e0]
- Updated dependencies [84134e0]
  - @parity/product-sdk-terminal@0.8.0
  - @parity/product-sdk-keys@0.3.22
  - @parity/product-sdk-tx@0.4.5

## 0.2.7

### Patch Changes

- Updated dependencies [46e3592]
  - @parity/product-sdk-terminal@0.7.4
  - @parity/product-sdk-keys@0.3.21
  - @parity/product-sdk-tx@0.4.4

## 0.2.6

### Patch Changes

- f987fd7: **Account to username: `lookupUsername` reads `Resources.Consumers` (#302).**

  The SDK could answer "who owns username X" and not the direction products actually need on a results
  or profile screen: "what is this account's username". `lookupUsername(chain, { account })` answers it
  from `Resources.Consumers`, which is keyed by account and carries both names plus the credibility.
  Two apps and the host's own Rust core each hand-rolled this decode; this replaces all three.

  ```ts
  const result = await lookupUsername(chain, { account: rootAddress });
  if (result.ok && result.value) console.log(displayUsername(result.value));
  ```

  **An account with no consumer record is `ok(null)`, not an error.** The chain was asked and answered.
  Everything that can genuinely fail arrives on the `err` channel as a `ProductIndividualityError`,
  with `IndividualityDecodeError` for a shape the descriptor says is impossible.

  The record is `{ liteUsername, fullUsername, credibility }`, plus three pure helpers:
  `displayUsername` (the claimed name, else the lite one), `canClaimFullUsername`, and `usernameBase`.
  The read pins no block by default: it reads the finalized head at call time and reports no block
  back, so pass `at` a `readPersonhoodState` result's `at.blockHash` when both answers must describe
  the same block.

  Four properties come from the pallet rather than from the descriptor, and none is visible to the
  compiler:

  - **A lite username is always present and always `<letters>.<digits>`**; a full username is letters
    only, with no dot.
  - **`fullUsername === null` is the chain's own precondition for claiming a bare name**, which is what
    `canClaimFullUsername` reports. The chain writes `full_username` and `Credibility::Person` in the
    same statement, so "has a full name" and "is a person" are equivalent by construction.
  - **A demoted person keeps `Person` and keeps their full username.** Demotion rewrites only that
    flag, so nothing else in the record separates a demoted person from the rest. `demoted: false` is
    a weaker statement than it looks, though: the chain sets the flag only when somebody submits
    `demote_auth_expired`, and nothing submits it automatically, so it also covers a person whose
    authorization expired and who has not been demoted yet. `credibility.lastUpdate` is surfaced for
    exactly that: seconds since the epoch, as a `number`, to compare against the chain's
    `PersonAuthDuration` and tell a current authorization from a stale one. This package does not read that constant, so it hands back the timestamp rather
    than a verdict.
  - **An empty username is a decode error**, in both fields, and a name that is not valid UTF-8 fails
    loudly rather than becoming U+FFFD. Empty is impossible on chain, and reading an empty full
    username as absent would make `canClaimFullUsername` offer a claim the chain rejects, since
    `Some("")` is still `Some`.

  `displayUsername` is the same rule the host applies for `account.getUserId().primaryUsername`, so for
  the signed-in user the two should agree and a disagreement means a stale session snapshot.

  The chain parameter is typed structurally as `ConsumersChain`, so anything with the storage shape
  satisfies it, including a test double. A compile-time assertion in `@parity/product-sdk` checks a real
  `getChainAPI` client still satisfies it, so a descriptor regeneration that changes the entry fails
  `pnpm typecheck` rather than failing at runtime in a product.

  **Breaking, and the reason for the minor: `resolvePeopleUsernameOwner` now returns `SS58String`
  rather than `0x` hex.** It reads storage that yields SS58, and `Resources.Consumers` is keyed by
  SS58, so the old hex return made every account to username round trip carry a manual conversion.
  `wallet.signMessageWithDotNsIdentity` is unaffected: its `accountId` result is still `0x` hex.
  Callers who relied on the hex return get `accountIdToHex`, newly exported from
  `@parity/product-sdk/identity`, which is the inverse of the existing `accountIdHexToBytes` and keeps
  the same 32-byte check.

  `@parity/product-sdk-auth` gets a documentation fix only. Its `SessionAddresses.rootAddress` doc, and
  the `product-sdk-transactions` skill that repeats it, both told callers `rootAddress` was "the right
  input for `lookupUsername`" while no such function existed anywhere in the repo. Both now name the
  package it lives in.

  Re-exported from the umbrella as `@parity/product-sdk/individuality`. Documented by the
  `product-sdk-individuality` skill.

- Updated dependencies [f987fd7]
  - @parity/product-sdk-address@0.2.0
  - @parity/product-sdk-terminal@0.7.3
  - @parity/product-sdk-keys@0.3.20
  - @parity/product-sdk-tx@0.4.3

## 0.2.5

### Patch Changes

- @parity/product-sdk-terminal@0.7.2
- @parity/product-sdk-keys@0.3.19
- @parity/product-sdk-tx@0.4.2

## 0.2.4

### Patch Changes

- @parity/product-sdk-keys@0.3.18
- @parity/product-sdk-terminal@0.7.1
- @parity/product-sdk-tx@0.4.1

## 0.2.3

### Patch Changes

- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
  - @parity/product-sdk-terminal@0.7.0
  - @parity/product-sdk-tx@0.4.0
  - @parity/product-sdk-keys@0.3.17

## 0.2.2

### Patch Changes

- @parity/product-sdk-keys@0.3.16
- @parity/product-sdk-terminal@0.6.2
- @parity/product-sdk-tx@0.3.2

## 0.2.1

### Patch Changes

- @parity/product-sdk-keys@0.3.15
- @parity/product-sdk-terminal@0.6.1
- @parity/product-sdk-tx@0.3.1

## 0.2.0

### Minor Changes

- cb0098f: Add `@parity/product-sdk-auth` — the QR/mobile sign-in + session-signing glue, lifted from playground-cli's `src/utils/{auth,signer,sessionSigner}.ts` plus the RFC-0010 allocation helper, and refactored so all env config (dApp id, product id, derivation index, People endpoints) is injected via `createAuthClient(config)` rather than imported from a product's own `config.ts`. One shared sign-in implementation for playground-cli, bulletin-deploy, and future product CLIs.

  **Public API:** `createAuthClient` / `resolveSigner` / RFC-0010 `requestResourceAllocation`, plus a `./ui` subpath (QR render + login/logout status formatters). The headless root pulls in no terminal-render code.

### Patch Changes

- Updated dependencies [cb0098f]
- Updated dependencies [cb0098f]
  - @parity/product-sdk-terminal@0.6.0
  - @parity/product-sdk-tx@0.3.0
  - @parity/product-sdk-keys@0.3.14
