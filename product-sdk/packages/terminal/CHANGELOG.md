# @parity/product-sdk-terminal

## 0.19.0

### Minor Changes

- 59800cd: **Pair with a truapi 0.35.0 host.** `@parity/truapi` moves from `^0.34.0` to `^0.35.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `8a3547dc87865cf2` to `e6d88d12107bf8d6`, so the schema a product speaks no longer matches a host still on 0.34.0. Every host surface has to move in the same window: an older host refuses statement submits and `observeOperationStatus` for NFT purses from this release.

  - **Product storage is kept per wallet**, with separate values for the signed-out state. A sign-in, sign-out or wallet switch changes what a key returns, so read values again after one. This also covers what the SDK stores there, such as the selected account and `SessionKeyManager`'s keys. The host gives values stored before the update to one owner, usually the first wallet restored or signed in.
  - **Breaking:** each `failed` item of an NFT purse operation's `Incomplete` status is now `{ key, reason }` instead of a key. `reason` is `MovedByOtherParty`, `TimedOut`, `Unfunded`, `MovesExhausted` or `Other`. The host package exports `NftPurseFailedItem` and `NftPurseFailureReason`.
  - On a light-client host, a statement submit succeeds once the statement is handed to the network. A store can still drop it, for instance when the account is full, and the product is not told.
  - A cheque made by a host on one side of this update cannot be deposited by a host on the other.
  - `isInsideContainer` finds `__HOST_API_TRANSPORT__` on the global object, so it also works in a worker script. A test that fakes `window` as a separate object has to define the transport on the global object.
  - The terminal keeps storage per wallet too, and still reads values that earlier releases stored. An earlier release does not read values this one writes.

### Patch Changes

- Updated dependencies [8eb036c]
- Updated dependencies [f86a094]
- Updated dependencies [8f46fac]
- Updated dependencies [a9b8cec]
- Updated dependencies [1e4bb80]
- Updated dependencies [08b4939]
- Updated dependencies [59800cd]
  - @parity/product-sdk-descriptors@0.19.0
  - @parity/product-sdk-signer@0.18.3
  - @parity/product-sdk-host@0.39.0
  - @parity/product-sdk-keys@0.6.0

## 0.18.1

### Patch Changes

- Updated dependencies [23b541c]
  - @parity/product-sdk-descriptors@0.18.0
  - @parity/product-sdk-host@0.38.1
  - @parity/product-sdk-signer@0.18.2
  - @parity/product-sdk-keys@0.5.17

## 0.18.0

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
  - @parity/product-sdk-host@0.38.0
  - @parity/product-sdk-signer@0.18.1
  - @parity/product-sdk-keys@0.5.16

## 0.17.2

### Patch Changes

- Updated dependencies [c4549a8]
- Updated dependencies [a491a41]
- Updated dependencies [e2e4762]
- Updated dependencies [89b0232]
- Updated dependencies [114cb57]
  - @parity/product-sdk-descriptors@0.17.0
  - @parity/product-sdk-host@0.37.2
  - @parity/product-sdk-signer@0.18.0
  - @parity/product-sdk-keys@0.5.15

## 0.17.1

### Patch Changes

- Updated dependencies [f8afa6f]
  - @parity/product-sdk-descriptors@0.16.0
  - @parity/product-sdk-host@0.37.1
  - @parity/product-sdk-signer@0.17.14
  - @parity/product-sdk-keys@0.5.14

## 0.17.0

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
  - @parity/product-sdk-host@0.37.0
  - @parity/product-sdk-signer@0.17.13
  - @parity/product-sdk-keys@0.5.13

## 0.16.0

### Minor Changes

- e686f3f: **Pair with a truapi 0.33.0 host.** `@parity/truapi` moves from `^0.32.0` to `^0.33.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `7c6a3a324db0decd` to `4bc9188c850e3b8c`, so the schema a product speaks no longer matches a host still on 0.32.0. Every host surface has to move in the same window.

  **`ChatManager.registerRoom` follows truapi 0.33's room ids.** The request takes `roomIdSource` (the product's own name for the room) and `config` (which parts of the room the product serves) in place of `roomId`. It resolves to `{ status, roomId }`, where `roomId` is the id the host derived for the room. Name the room with that `roomId` in every later call, such as `sendMessage`. A host before truapi 0.33 cannot create a room for a product on this release.

### Patch Changes

- Updated dependencies [e686f3f]
  - @parity/product-sdk-host@0.36.0
  - @parity/product-sdk-signer@0.17.12
  - @parity/product-sdk-keys@0.5.12

## 0.15.0

### Minor Changes

- 73fbe82: **Pair with a truapi 0.32.0 host.** `@parity/truapi` moves from `^0.31.0` to `^0.32.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `cebcc89a5e45bbd3` to `7c6a3a324db0decd`, so the schema a product speaks no longer matches a host still on 0.31.0. Every host surface has to move in the same window.

  What changed in the truapi surface, and how the SDK absorbs it:

  - **`Materials` replaces `Effect`. Breaking for faces.** The `Effect` node is gone, along with `EffectProps` and its one effect, `Rainbow`. A host on 0.32.0 refuses a tree that still carries it. In its place, a `Materials` node runs shader layers over its children. Each layer names a material published on Bulletin by its 32-byte BLAKE2b-256 hash and passes one argument per parameter. A host that cannot draw the layers, or a material that fails to load, draws the children plain, so the children are the fallback look.
    - `@parity/product-sdk-react-renderer` replaces the `Effect` component with `<Materials layers={...}>`.
    - `@parity/product-sdk-renderer` validates the node:
      - **Errors:** `validateFace` reports `missing-field` for a layer without `args` (an empty list is fine), `material-not-id` for a material that is not `0x` and 64 hex digits, `unknown-parameter` and `unknown-image-ref` for tags outside the protocol, `parameter-wrong-length` for a vector of the wrong arity, and `parameter-not-bits` for a number that is not a 32-bit pattern.
      - **Warning:** it reports `materials-without-layers` for an empty stack and `parameter-not-finite` for an Infinity or NaN argument, both of which a host draws plain.
    - **Writing numbers.** The protocol carries a material's numbers as IEEE 754 single-precision bit patterns, so the new `floatBits(0.5)` helper writes them; a bare `0.5` is refused.
    - **New type re-exports:** the renderer also re-exports `MaterialsProps`, `MaterialInstance`, `Parameter` and `ImageRef`, and no longer re-exports `Effect`.
    - **Migration:** replace `<Effect effect="Rainbow">…</Effect>` with `<Materials layers={[...]}>…</Materials>`, or drop the wrapper.
  - **The terminal clears a product's storage on request.** truapi 0.32.0 calls `productStorage.clearProduct(productId)` when the core clears a product's state, and the callback is required.
    - **New layout:** the terminal now keeps product values in one directory per product under `<storageDir>/product/`, and `clearProduct` empties that directory and tells any open `localStorage` subscription the value is gone.
    - **Older values:** values an older terminal wrote flat in `product/` are still read, and each moves into its product's directory the next time its key is written. A flat file's name does not say which product owns it, so `clearProduct` leaves those files in place and marks the cleared product so it never reads them again. Another product's values are untouched.
  - **`renderer.failureSubscribe`** reports the `Materials` nodes a host drew plain, and why (`MaterialFailure`). Not modeled by the SDK; reachable through `getTruApi()`.
  - **`system.featureSupported` takes a `Materials` question** (format version, features). A product asks before sending materials, and a host built before 0.32.0 answers with an error, which reads as no. The SDK's own `featureSupported` use is chain-only and unchanged.
  - **`contacts.usernames`** answers the dotNS usernames of the user's unblocked chat contacts, for the game product only; every other product gets `Unsupported`. Not modeled by the SDK.
  - **`nftPurse.listCheques`** lists the NFT cheques a product created. Not modeled by the SDK yet; reachable through `getTruApi()`.
  - **Three envelope codecs are renamed** after the payload they carry: `VersionedHostCreateTransactionRequest` is `VersionedProductAccountTxPayload`, `VersionedHostCreateTransactionWithLegacyAccountRequest` is `VersionedLegacyAccountTxPayload`, and `VersionedRemotePreimageSubmitError` is `VersionedPreimageSubmitError`. The bytes are unchanged and the SDK names none of them.
  - **Inside a native host, a product encodes its own frames** over the `window.__HOST_API_TRANSPORT__` channel the host's container injects, so it speaks the protocol version it was built against. `@parity/truapi` handles the transport.
    - **One change in reset handling:** when the product's own SDK cannot decode a frame, it resets the work in flight but the host's connection, and so its status, stays `connected`. Before, a reset always came with a lost and regained link.
    - **Fix in `@parity/product-sdk-host`:** the streams it opens again after a reset (chat and Pocket card actions, NFT purse watches) waited for that status change, so they stopped for good. They now open again after a short wait when the status stays `connected`: 250 ms at first, growing to 30 s while each reopened stream is reset again. An item, a real reconnect, or a minute without a reset starts the waits over.
  - `@parity/truapi-host` moves to `^0.32.0` alongside.

### Patch Changes

- Updated dependencies [73fbe82]
- Updated dependencies [73fbe82]
  - @parity/product-sdk-host@0.35.0
  - @parity/product-sdk-signer@0.17.11
  - @parity/product-sdk-keys@0.5.11

## 0.14.0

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
- Updated dependencies [705abbd]
- Updated dependencies [705abbd]
  - @parity/product-sdk-host@0.34.0
  - @parity/product-sdk-signer@0.17.10
  - @parity/product-sdk-keys@0.5.10

## 0.13.9

### Patch Changes

- Updated dependencies [5dab257]
  - @parity/product-sdk-host@0.33.0
  - @parity/product-sdk-signer@0.17.9
  - @parity/product-sdk-keys@0.5.9

## 0.13.8

### Patch Changes

- Updated dependencies [a708cb6]
  - @parity/product-sdk-host@0.32.0
  - @parity/product-sdk-signer@0.17.8
  - @parity/product-sdk-keys@0.5.8

## 0.13.7

### Patch Changes

- Updated dependencies [a413d28]
- Updated dependencies [a413d28]
  - @parity/product-sdk-host@0.31.0
  - @parity/product-sdk-signer@0.17.7
  - @parity/product-sdk-keys@0.5.7

## 0.13.6

### Patch Changes

- Updated dependencies [f33ca4f]
- Updated dependencies [f33ca4f]
  - @parity/product-sdk-host@0.30.1
  - @parity/product-sdk-signer@0.17.6
  - @parity/product-sdk-keys@0.5.6

## 0.13.5

### Patch Changes

- Updated dependencies [f508532]
  - @parity/product-sdk-host@0.30.0
  - @parity/product-sdk-signer@0.17.5
  - @parity/product-sdk-keys@0.5.5

## 0.13.4

### Patch Changes

- Updated dependencies [e9bfd25]
  - @parity/product-sdk-host@0.29.0
  - @parity/product-sdk-signer@0.17.4
  - @parity/product-sdk-keys@0.5.4

## 0.13.3

### Patch Changes

- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
  - @parity/product-sdk-host@0.28.0
  - @parity/product-sdk-signer@0.17.3
  - @parity/product-sdk-keys@0.5.3

## 0.13.2

### Patch Changes

- c712386: Optional-chain the `NodeJS.ErrnoException` code read in the file-cache error handlers. `allowance-cache.ts` and `node-storage.ts` read `(err as NodeJS.ErrnoException).code` without a guard, so a non-Error throw would itself throw on `.code` inside the catch and mask the original failure. Match `json-cache.ts`, which already uses `?.code`.
- Updated dependencies [c712386]
- Updated dependencies [c712386]
  - @parity/product-sdk-keys@0.5.2
  - @parity/product-sdk-host@0.27.1
  - @parity/product-sdk-signer@0.17.2

## 0.13.1

### Patch Changes

- Updated dependencies [d076015]
  - @parity/product-sdk-host@0.27.0
  - @parity/product-sdk-signer@0.17.1
  - @parity/product-sdk-keys@0.5.1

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

- dde3b0d: Drop the direct `@novasamatech/storage-adapter` dependency. Terminal only used its `StorageAdapter` type, which is now declared locally in `node-storage.ts` (structurally identical, so `createNodeStorageAdapter()` is still accepted by `host-papp`'s `createPappAdapter`). The package is still installed transitively through `@novasamatech/host-papp`; this just removes it from terminal's own manifest and published types.
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
- Updated dependencies [dde3b0d]
  - @parity/product-sdk-host@0.26.0
  - @parity/product-sdk-logger@0.1.2
  - @parity/product-sdk-keys@0.5.0
  - @parity/product-sdk-signer@0.17.0

## 0.12.0

### Minor Changes

- 133451f: Add `deriveEntropy(session, productId, key)` — client-side RFC-0007 product-entropy derivation for terminal (QR/SSO) sessions, conforming to host-spec §C.8.

  The paired `UserSession` carries `rootEntropySource` (RFC-0007 layer 1), so layers 2 and 3 are computed locally with no host round-trip:

  ```
  layer2 = blake2b256_keyed(key = blake2b256(utf8(productId)), msg = rootEntropySource)
  result = blake2b256_keyed(key = callerKey,                   msg = layer2)
  ```

  Entropy derived here matches what an in-container app gets from `@parity/product-sdk-host`'s `deriveEntropy` for the same wallet + product + key, so entropy-derived keys interoperate across web and terminal clients. The implementation is pinned against the canonical cross-language conformance vectors shared with the Rust, Kotlin and Swift hosts.

  `productId` is case-sensitive and used verbatim, and the host scopes it per deployment — production, PR previews and local dev derive different entropy. Pass the same identifier you pass as `productId` to `getBulletinSigner` and as `options.productId` to `requestResourceAllocation` — not `adapter.appId`, which is a local storage namespace. (refs #254)

### Patch Changes

- Updated dependencies [133451f]
  - @parity/product-sdk-signer@0.16.2

## 0.11.1

### Patch Changes

- @parity/product-sdk-signer@0.16.1
- @parity/product-sdk-keys@0.4.3

## 0.11.0

### Minor Changes

- df6b2c0: Host and terminal signer factories accept an optional `txExtVersion`, defaulting to `0`. It names the transaction extension version used to encode the supplied extensions; the host or paired wallet chooses V4 or V5 from it and the runtime metadata. Setting another version forwards it unchanged without re-encoding the extension bytes.

### Patch Changes

- Updated dependencies [df6b2c0]
  - @parity/product-sdk-signer@0.16.0
  - @parity/product-sdk-keys@0.4.2

## 0.10.1

### Patch Changes

- @parity/product-sdk-signer@0.15.1
- @parity/product-sdk-keys@0.4.1

## 0.10.0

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
- Updated dependencies [a0fcb48]
- Updated dependencies [a0fcb48]
  - @parity/product-sdk-keys@0.4.0
  - @parity/product-sdk-signer@0.15.0

## 0.9.1

### Patch Changes

- @parity/product-sdk-signer@0.14.6
- @parity/product-sdk-keys@0.3.26

## 0.9.0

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

- a85b489: **Default to a statement store endpoint that resolves (#365).**

  `createTerminalAdapter({ appId })` with no `endpoints` could not reach a statement store at all. Its
  default was `SS_PASEO_STABLE_STAGE_ENDPOINTS`, whose hostname no longer exists. The Paseo people
  chain it names is not down: it moved to the system slot and its RPC gained a `-system-` segment.
  host-papp has not followed, and that constant is unchanged from 0.6.17 through 0.10.0.

  The new default is `wss://paseo-people-next-system-rpc.polkadot.io`, which is the chain the Polkadot
  app's nightly build connects to, and the one this repo's own `paseo-individuality` descriptor has
  addressed all along.

  **New: `StatementStoreNetworks`**, replacing the flat endpoint constants.

  Keys match `BULLETIN_RPCS` in `@parity/product-sdk-host`, so one network has one name across the SDK.

  | Key          | Endpoint                                         |
  | ------------ | ------------------------------------------------ |
  | `paseo`      | `wss://paseo-people-next-system-rpc.polkadot.io` |
  | `previewnet` | `wss://previewnet.substrate.dev/people`          |

  `previewnet` was live before this change and was not re-exported, so reaching it meant importing
  from `@novasamatech/host-papp` directly. `StatementStoreEnvironment` is exported as its key type.

  **Removed: `SS_PASEO_STABLE_STAGE_ENDPOINTS`.** Minor rather than patch, because surface is removed,
  which on 0.x signals a breaking change. Nothing was reachable through it, so any caller passing it
  as `endpoints` was already unable to connect; replace it with `StatementStoreNetworks.paseo`.

  `SS_STABLE_STAGE_ENDPOINTS` is still exported. It resolves but refuses connections from outside the
  Parity network, which fits an internal-only host rather than a retired one, so it is kept until it
  has been retested on VPN.

  **Smaller published bundle.** `treeshake` is now on, dropping the in-source test blocks that shipped
  as dead code. `dist/index.js` goes from 50,146 to 13,335 bytes, with every export unchanged.

  **Pairing needs both sides on the same chain**, and the pairing handshake does not carry one. The
  phone picks its people chain per build flavour, so a preview-flavour phone still needs
  `endpoints: StatementStoreNetworks.previewnet` passed explicitly.

### Patch Changes

- a85b489: **Name the host-papp version the module actually pins.** The `host.ts` module doc still said `0.7.7` three bumps after the fact; the package pins `0.10.0` exactly.

  No behaviour change. The public shapes of `AllocatableResource` and `OnExistingAllowancePolicy` are now pinned by a type assertion in the module's test block, so a future host-papp bump that reshapes either fails typecheck naming the type instead of depending on whether this repo happens to construct the changed variant.

  - @parity/product-sdk-signer@0.14.5
  - @parity/product-sdk-keys@0.3.25

## 0.8.2

### Patch Changes

- @parity/product-sdk-signer@0.14.4
- @parity/product-sdk-keys@0.3.24

## 0.8.1

### Patch Changes

- d0260a1: **Derive `txExtVersion` from the extrinsic format list, so a V5-only runtime can be signed again.**

  The signer factories fill the truapi `create_transaction` field `txExtVersion`. Since host `0.18.0` and terminal `0.8.0` the V5 value was gated on the runtime's transaction-extension version map (surfaced by PAPI as the keys of `metadata.extrinsic.signedExtensions`) containing `5`. No runtime declares extension version `5`, every deployed runtime declares only `0`, so that branch was unreachable and signing threw on any runtime offering extrinsic format 5 without format 4.

  Both `@parity/product-sdk-host`'s `getAccountsProvider` signers and `@parity/product-sdk-terminal`'s session signers now read `metadata.extrinsic.version` alone: format 4 gives `0`, otherwise format 5 gives `5`, otherwise a throw naming the formats the runtime offers. That restores the behaviour published in host `0.17.0` and terminal `0.7.4`, and keeps the explicit rejection `0.18.0` added for a runtime offering neither format, where earlier versions sent the highest format number to a host that cannot use it. Both packages now also decode the tracked chain metadata under test, which is the check that would have caught this.

  `0` and `5` are the values host-rust-core's `build_local_transaction` accepts, and that is the host iOS and dot.li run. What the field means is still open in product-sdk#339: the truapi protocol documents it as a transaction-extension version and the Android host reads it that way, so `5` is not universally correct. This release does not settle that.

  No behaviour change on any chain the SDK ships against. They all offer extrinsic format 4, so `txExtVersion` was and remains `0`.

  - @parity/product-sdk-signer@0.14.3
  - @parity/product-sdk-keys@0.3.23

## 0.8.0

### Minor Changes

- 84134e0: **Stop `adapter.destroy()` from logging benign `DestroyedError` teardown noise, and export the filter consumers were hand-rolling.**

  Destroying the terminal adapter while a statement-subscription observable is still live makes `@novasamatech/statement-store` log `Statement subscription error: Client destroyed` to `console.error` synchronously, from inside `disconnect()`. Draining the tracked unsubscribe RPCs does not cover that observable's error emission, so the line still escaped, and every consumer (bulletin-deploy, playground-cli, d3pot) hand-rolled a filter to keep clean CLI output.

  `destroy()` now runs the disconnect under a scoped `console.error` filter that drops only the benign teardown line and restores itself in a `finally` — every other `console.error` passes through untouched, so a genuine error during teardown is still visible, and overlapping `destroy()`s can't strand the patch. This restores (and narrows) the suppression a previous refactor had removed in favour of an ordering-only approach that didn't reach the upstream error.

  Also exports `isBenignTeardownError(error: unknown): boolean`, the predicate `destroy()` uses. It matches on the message text (`Client destroyed`), not the error name, so it never swallows another package's `DestroyedError` — notably `@parity/product-sdk-signer`'s. Export it so a consumer with its own `console.error` guard can drop the same line without reinventing the match.

### Patch Changes

- 84134e0: **Derive `txExtVersion` from the transaction-extension version map, not the extrinsic format version.**

  The signer factories fill the truapi `create_transaction` field `txExtVersion` with the **transaction-extension** version the host must decode extension values under. It was being derived from `metadata.extrinsic.version` — the extrinsic _format_ versions (`4` / `5`) — which is a different concept (host-rust-core#528). For a V4 extrinsic the value is a fixed `0`; for a V5 general transaction it is a transaction-extension version from the runtime's v16 `transactionExtensionsByVersion` map (surfaced by PAPI as the keys of `metadata.extrinsic.signedExtensions`), which the host and runtime agree is `5` — a value that must exist in that map, not the highest extrinsic format number.

  Both `@parity/product-sdk-host`'s `getAccountsProvider` signers and `@parity/product-sdk-terminal`'s session signers now read `extrinsic.signedExtensions`: V4 → `0`, else the general transaction-extension version `5` if the runtime lists it (throwing otherwise, rather than sending a format number the host can't decode under).

  No behaviour change on the chains the SDK ships against today: they all offer extrinsic V4, so `txExtVersion` was and remains `0`. The bug was latent — it only produced a wrong value (the format number `5`) on a hypothetical V5-only runtime, which is exactly the case this corrects.

  - @parity/product-sdk-signer@0.14.2
  - @parity/product-sdk-keys@0.3.22

## 0.7.4

### Patch Changes

- 46e3592: **Use the signed V4 envelope when a runtime also advertises V5.**

  Product-account signers now prefer an advertised Extrinsic V4 format because metadata alone cannot prove that the connected host implements a runtime's V5 authorization pipeline. V5-only runtimes continue to use V5, preserving explicit host capability errors and future authorization support.

- Updated dependencies [46e3592]
  - @parity/product-sdk-signer@0.14.1
  - @parity/product-sdk-keys@0.3.21

## 0.7.3

### Patch Changes

- Updated dependencies [f987fd7]
- Updated dependencies [f987fd7]
  - @parity/product-sdk-signer@0.14.0
  - @parity/product-sdk-keys@0.3.20

## 0.7.2

### Patch Changes

- Updated dependencies [3655724]
- Updated dependencies [3655724]
- Updated dependencies [3655724]
  - @parity/product-sdk-signer@0.13.0
  - @parity/product-sdk-keys@0.3.19

## 0.7.1

### Patch Changes

- @parity/product-sdk-signer@0.12.1
- @parity/product-sdk-keys@0.3.18

## 0.7.0

### Minor Changes

- bffc04a: Typed `AllowanceExpiredError` for signs that fail on a lapsed allowance.

  New `AllowanceExpiredError` in `@parity/product-sdk-signer` (extends
  `SignerError`, so it carries the shared `SdkError` marker; `.resource` names
  the lapsed allowance, `.cause` holds the underlying failure). The terminal
  session signers (`signTx` via `session.createTransaction`, `signBytes` via
  `session.signRaw`) now reject with it when the failure is the statement-store
  `NoAllowanceError` (matched directly or anywhere on the `cause` chain) instead
  of a generic `Error` — so consumers can `catch (e) { if (e instanceof
AllowanceExpiredError) … }` and prompt a re-pair, rather than string-matching
  console output.

  Deliberately **thrown**, not returned as a `Result` `err`: it surfaces at
  PAPI's `PolkadotSigner.signTx`/`signBytes` boundary, whose contract is a
  rejecting Promise — an intentional exception to the SDK-wide Result
  convention. Re-exported from `@parity/product-sdk-terminal` (which gains a
  `@parity/product-sdk-signer` workspace dependency).

  Note: the root-cause fix for the 240 s hang before this error is even
  reachable lives upstream in `@novasamatech/host-papp`
  (`awaitReplyOrAckFailure` drops rejected ACKs) and is tracked separately.

- bffc04a: Allow the `-terminal/host` allocation APIs to target an explicit `productId`.

  `requestResourceAllocation` (via `options.productId`), `getCachedAllocation`,
  `ensureSlotAccountSigner`, and `createSlotAccountSigner` (via a trailing
  optional `productId` parameter) can now override `adapter.appId` for both the
  wire `callingProductId` and the slot-cache namespace. Defaults to
  `adapter.appId` — no behavior change for existing callers.

  Fixes the PGAS mis-mapping footgun where an app whose product id differs from
  the terminal's storage `appId` gets its sponsored-gas allowance minted and
  auto-mapped on the wrong on-chain account, and brings the allocation side in
  line with the signer/read side (`createSessionSignerForAccount`,
  `getBulletinSigner`), which already takes an explicit `productId`. Consumers
  can delete their `{ ...adapter, appId: productId }` spread workarounds.

  > **Warning:** thread the **same** `productId` through **all four** allocation
  > APIs — `requestResourceAllocation`, `getCachedAllocation`,
  > `ensureSlotAccountSigner`, and `createSlotAccountSigner`. Deleting the
  > `{ ...adapter, appId }` spread without passing `productId` everywhere silently
  > reintroduces the wrong-account PGAS mint (allowance minted / auto-mapped on
  > the account derived from `adapter.appId` instead of your product's account),
  > which is exactly the footgun this change closes.

### Patch Changes

- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
- Updated dependencies [bffc04a]
  - @parity/product-sdk-signer@0.12.0
  - @parity/product-sdk-keys@0.3.17

## 0.6.2

### Patch Changes

- @parity/product-sdk-keys@0.3.16

## 0.6.1

### Patch Changes

- @parity/product-sdk-keys@0.3.15

## 0.6.0

### Minor Changes

- cb0098f: **Resource allocation:** export the RFC-0010 API from the package root — the cached, adapter-scoped `requestResourceAllocation`, plus a new cache-free `sendResourceAllocation(session, productId, resources, onExisting)` primitive for consumers that hold only a `productId` and manage their own policy. The `AllocatableResource`, `ApAllocationOutcome`, `OnExistingAllowancePolicy`, and `RequestResourceAllocationOptions` types (all derived from `UserSession`, so they can't drift from the host codec) are exported alongside. Lets `@parity/product-sdk-auth` delegate instead of maintaining a second hand-declared copy of the wire types and call.

  **Session signer self-derivation:** `createSessionSigner` / `createSessionSignerForAccount` now soft-derive the product account's public key from the session root when `ProductAccountRef.publicKey` is omitted, instead of falling back to the wallet's _selected_ account. The old fallback silently produced an invalid signature for any product account that wasn't the currently-selected one. Callers (playground-cli, bulletin-deploy, product-sdk-auth) no longer need to hand-derive and pass `publicKey`. Adds a `@parity/product-sdk-keys` dependency.

  Also export the derivation helpers that were previously duplicated in downstream packages: `sessionRootPublicKey(session)`, `deriveProductPublicKey(session, ref)`, and the `INCOMPLETE_SESSION_MESSAGE` constant. Consumers that need a product address without building a signer (e.g. a login-status display) can now share terminal's single derivation path instead of reimplementing it.

### Patch Changes

- @parity/product-sdk-keys@0.3.14

## 0.5.4

### Patch Changes

- 8dd1232: chore(deps): bump polkadot-api to 2.1.6

  Updates the `polkadot-api` catalog entry `^2.1.5` → `^2.1.6` (2.1.6 carries the
  double-notification fix). Every published package resolves `polkadot-api`
  through `catalog:`, so each one's published `dependencies` range moves to
  `^2.1.6`. There is no source change in any package — these are patch bumps to
  ship the new floor via the published `catalog:` resolution.

  Releases the catalog bump from #223, which was merged to `main` without a
  changeset.

## 0.5.3

### Patch Changes

- c39332e: chore(deps): bump @novasamatech/\* host SDKs to 0.8.9

  Update the upstream host-API SDKs to the 0.8.9 release:

  - catalog: `@novasamatech/host-api` and `@novasamatech/host-api-wrapper` `^0.8.8` → `^0.8.9`
  - terminal: `@novasamatech/host-papp`, `@novasamatech/statement-store`, `@novasamatech/storage-adapter`, and `@novasamatech/substrate-slot-sr25519-wasm` `^0.8.8` → `^0.8.9`

  `@novasamatech/sdk-statement` is unaffected (separate package, latest is 0.6.0).

## 0.5.2

### Patch Changes

- 9ce5ab2: **Sign messages with the account that owns a People / People Lite DotNS username, plus a catalog bump to `@novasamatech/host-api` 0.8.8.**

  ### `@parity/product-sdk` — `wallet.signMessageWithDotNsIdentity`

  - `wallet.signMessageWithDotNsIdentity({ peopleChain, username?, message })` — resolves `Resources.UsernameOwnerOf` on the supplied People / Individuality chain descriptor, then signs the message with that account through the host's legacy-account signing path. Returns `{ username, accountId, signature }`.
  - A matching `useWallet` action surfaces the same call from React.
  - Falls back to the host's primary DotNS username when none is supplied (via the host's `accounts.getUserId()` — triggers a host identity-permission prompt).

  **Implementation note (worth knowing for consumers).** The owning account is named explicitly via the host's `getLegacyAccountSigner({ publicKey })` rather than matched against an enumerated wallet list. On Proof-of-Personhood / product-account hosts (e.g. Polkadot Desktop), the connected-accounts list returned by `getLegacyAccounts()` is intentionally empty — the host exposes only per-dapp product accounts via enumeration and never surfaces the user's identity account. Such hosts still sign with that account when it's _named explicitly_ (typically behind a user-approval prompt), and that's the path this flow uses.

  **Chain-connection lifecycle is automatic.** The SDK reuses an existing chain client when `app.chain.connect({ ..., <name>: peopleChain })` was called upfront (matched by genesis), and falls back to opening a transient connection otherwise. For long-running apps, call `app.chain.connect` once at startup to avoid the cold-path cost.

  ### `@parity/product-sdk-signer` — `SignerManager.getUserId()`

  `SignerManager.getUserId()` wraps the existing `HostProvider.getUserId()` for callers that want to fetch the host primary username without going through a product-account-derivation flow. Returns `HostUnavailableError` when not connected via host, `DestroyedError` after `destroy()`.

  ### Catalog bump — `@novasamatech/host-api` family `^0.8.7` → `^0.8.8`

  `@novasamatech/host-api`, `@novasamatech/host-api-wrapper`, `@novasamatech/host-papp`, `@novasamatech/statement-store`, `@novasamatech/storage-adapter`, and `@novasamatech/substrate-slot-sr25519-wasm` move from `^0.8.7` to `^0.8.8`. The headline from upstream is the **legacy sign-request protocol** (PR #218): new `signRawLegacy` / `createTransactionLegacy` UserSession methods plus the matching SCALE codecs (`SignRawLegacyRequest`/`Response`, `CreateTransactionLegacyRequest`, `LegacyTransaction`). This is the protocol scaffolding the new `signMessageWithDotNsIdentity` flow relies on for signing with a wallet's identity account.

  No session/secrets codec changes — `terminal`'s `testing.ts` codec mirror round-trips cleanly against 0.8.8; both interop suites pass.

  ### Example

  ```ts
  import { createApp } from "@parity/product-sdk";
  import { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";

  const app = await createApp({ name: "my-app" });

  // Recommended: connect the People chain upfront to share one chainHead
  // subscription across every subsequent identity sign.
  await app.chain.connect({ people: paseo_individuality });

  // No prior `app.wallet.connect()` required — the signing flow names the
  // identity account directly and the host prompts the user to approve.
  //
  // Omit `username` to sign with the host's primary username (the one shown
  // for the currently-logged-in user), or pass it explicitly to sign with a
  // specific People-chain identity the user owns.
  const { username, accountId, signature } =
    await app.wallet.signMessageWithDotNsIdentity({
      peopleChain: paseo_individuality,
      message: "verifying ownership",
    });
  ```

## 0.5.1

### Patch Changes

- acb2228: **Bump `@novasamatech/host-api` family from `^0.8.7-2` to `^0.8.7` (stable).**

  Stable `0.8.7` is now published across the family (`host-api`, `host-api-wrapper`, `host-papp`, `statement-store`, `storage-adapter`, `substrate-slot-sr25519-wasm`). This bump removes the prerelease specifier from the published artifact — consumers see a cleaner semver range and get the same upstream code we've been testing against.

  ### Delta vs `0.8.7-2`

  - **`MAX_SSO_REQUEST_SIZE` raised** in `host-papp`: 256 KiB → 500 KiB. Larger Mobile-SSO statements now flow without splitting.
  - **`ExpiryTooLowError` / `AccountFullError` constructors** in `statement-store` accept `bigint` instead of `number`. Internal — our code doesn't construct these directly.
  - **New additive exports** in `statement-store`: `PRIORITY_EPOCH_OFFSET`, `createExpiryAllocator`, `ExpiryAllocator`, `submitWithRetry`, `isPriorityTooLow`, `SubmitRetryOptions`, `signAndSubmitStatement`, `submitStatementOnce`, `SubmitStatementParams`. Not consumed by product-sdk; opt-in for downstream callers.
  - **No session/secrets codec changes.** The `testing.ts` codec mirror in `@parity/product-sdk-terminal` continues to round-trip through the real `SsoSessionManager` and `UserSecretRepository` against 0.8.7 — both interop tests pass.

  No public API change on the product-sdk side; no migration needed.

## 0.5.0

### Minor Changes

- 2124e02: **Bump `@novasamatech/host-api` family from `^0.8.6` to `^0.8.7-2`.** Picks up the upstream `deviceEncPubKey` addition on the V2 session schema (PR #212), the statement-store allowance-slot-prover fix (PR #214 — `createSr25519Prover` → `createSlotAccountProver`), and the `ExpiryTooLow` retry fix in `submitWithRetry`.

  One consumer-visible behavioral change worth flagging up front:

  > **CLI consumers using `@parity/product-sdk-terminal`** — host-papp `0.8.7-1` renamed the on-disk session storage key (`SsoSessionsV2` → `SsoSessionsV3`) and added a required `deviceEncPubKey: Bytes(65)` field on the persisted session. Sessions persisted from a previous CLI run will be invisible after upgrading; users will need to re-pair their phone the first time they launch the upgraded CLI. The `UserSecretsV2_<sessionId>.json` file format is unchanged.

  ### What's new

  **Upstream catalog bump.** `@novasamatech/host-api`, `@novasamatech/host-api-wrapper`, `@novasamatech/host-papp`, `@novasamatech/statement-store`, `@novasamatech/storage-adapter`, and `@novasamatech/substrate-slot-sr25519-wasm` move from `^0.8.6` to `^0.8.7-2`. Headlines from upstream (between `release: 0.8.6 (#208)` and `chore(release): publish 0.8.7-2`):

  - **`deviceEncPubKey` on the V2 session schema** (upstream PR #212). The persisted session codec gains a required `deviceEncPubKey: Bytes(65)` — the paired phone's long-lived ECDH key, lifted from `HandshakeResponseV2.deviceEncPubKey`, used by the host's device-sync channel. The storage key was renamed `SsoSessionsV2 → SsoSessionsV3` in the same release; the old graceful-degrade for V2 blobs is gone.
  - **Statement-store allowance-slot-prover fix** (upstream PR #214). `AllowanceService.getStatementStoreProver` now uses `createSlotAccountProver` instead of `createSr25519Prover` — fixes a signature-scheme mismatch when proving slot-account-derived secrets. No public API change on our side (our `getStatementStoreProver` wrapper passes through unchanged), but the proofs the returned prover emits are now of the correct scheme.
  - **`ExpiryTooLow` retry handling in `submitWithRetry`** (upstream `73cb870`). Internal to host-papp/statement-store retry logic; no consumer-side change.

  ### `@parity/product-sdk-terminal`

  Internal codec mirror used by `createTestSession` updated to match host-papp 0.8.7-2's reshaped session schema:

  - Appended `deviceEncPubKey: Bytes(65)` to the mirrored codec; the synthesized field reuses the remote peer's P-256 encryption pubkey (same value already used for `identityChatPublicKey` and `ssoEncPubKey`).
  - Storage-key rename: `SsoSessionsV2.json` → `SsoSessionsV3.json`. The in-source unit tests and TSDoc references all updated.

  No public-API change; `createTestSession`'s signature is unchanged. The interop test continues to round-trip the synthesized session through the real `SsoSessionManager` and `UserSecretRepository` to catch upstream drift early — both interop suites pass against host-papp 0.8.7-2.

  ### `@parity/product-sdk-host`, `@parity/product-sdk-signer`, `@parity/product-sdk-statement-store`

  Patch-bumped to signal "tested against host-api(-wrapper) 0.8.7-2" via the published peer-dep / catalog resolution. No source change; runtime behavior is unchanged.

  ### Migration

  **`@parity/product-sdk-terminal` — existing sessions need to be re-paired.** No source change required, but any sessions persisted to disk by a previous CLI run will be invisible after upgrading. host-papp 0.8.7-2 reads from `<storageDir>/<appId>_SsoSessionsV3.json`; the previous `SsoSessionsV2.json` path is no longer consulted, and the old graceful-degrade for stale blobs is gone.

  What this means in practice:

  - A user upgrading the CLI will see the same UX they'd see on a fresh install — `waitForSessions` returns no sessions until they complete a QR pairing.
  - The old `SsoSessionsV2.json` file is not deleted, just ignored. Optional cleanup: surface a one-liner to the user ("we updated the session format, please re-pair") and `fs.unlink` the legacy path.
  - The `UserSecretsV2_<sessionId>.json` file format is unchanged; legacy secrets files become orphaned (the new session has a different `sessionId`) but don't cause errors.
  - Synthesized test sessions emitted by `createTestSession` automatically write to the new path — no test code change needed unless your tests asserted on the old filenames.

## 0.4.0

### Minor Changes

- a2fd276: **Expose host-papp's allowance service through `@parity/product-sdk-terminal` with CLI-friendly defaults — including cache-only probes that never trigger a wallet prompt.**

  Four new helpers:

  - `getBulletinSigner(adapter, productId, sessionId?): Promise<PolkadotSigner>` — prompt-allowed fetch (cache hit, or wallet round-trip on miss).
  - `getStatementStoreProver(adapter, productId, sessionId?): Promise<StatementProver>` — same for the statement-store path.
  - `hasBulletinAllowance(adapter, productId, sessionId?): Promise<boolean>` — **cache-only probe**, never prompts the wallet. Resolves `true` when an allowance slot for `(sessionId, productId, bulletin)` is already cached on disk; `false` when it isn't. Use for login health checks, readiness probes, or any path that must not surface a phone dialog.
  - `hasStatementStoreAllowance(adapter, productId, sessionId?): Promise<boolean>` — same for statement-store.

  All four share the same defaulting + error idiom:

  - `sessionId` defaults to the only paired session. When zero or more than one sessions are paired and no id is supplied, all four throw `AllowanceError` with `reason: 'NoSession'`.
  - The fetching helpers (`getBulletinSigner` / `getStatementStoreProver`) unwrap host-papp's neverthrow `ResultAsync` to a `Promise<T>` that throws `AllowanceError` on failure — matching the throwy/async idiom of `createSessionSigner` and `requestResourceAllocation`.
  - The cache-only helpers (`has*Allowance`) read host-papp's encrypted on-disk allowance file directly via a vendored mirror of host-papp's `AllowanceRepository` codec. The mirror will be retired once host-papp exposes a cache-only probe on its public surface; the public surface here won't change.

  `AllowanceError` (and the `AllowanceErrorReason` / `AllowanceService` types) are now re-exported from `@parity/product-sdk-terminal`, so consumers don't need a direct `@novasamatech/host-papp` import.

  ```ts
  import {
    createTerminalAdapter,
    getBulletinSigner,
    hasBulletinAllowance,
    AllowanceError,
  } from "@parity/product-sdk-terminal";

  const adapter = createTerminalAdapter({ appId: "my-cli" });
  // ... QR pair, await waitForSessions(adapter) ...

  if (await hasBulletinAllowance(adapter, "my-cli.dot")) {
    // happy path — no wallet prompt risk
    const signer = await getBulletinSigner(adapter, "my-cli.dot");
    await bulletinClient.tx.TransactionStorage.store({ data }).signAndSubmit(
      signer
    );
  } else {
    console.log("Approve the allowance request on your phone…");
    const signer = await getBulletinSigner(adapter, "my-cli.dot");
    // …
  }
  ```

  The existing `@parity/product-sdk-terminal/host` subpath (`ensureSlotAccountSigner`, `requestResourceAllocation`, `createSlotAccountSigner`, `getCachedAllocation`) is unchanged. Use the `./host` subpath when you need explicit multi-session handling, batched allocation requests, or cache inspection.

## 0.3.2

### Patch Changes

- d4bc935: Bump `@novasamatech/host-api`, `@novasamatech/host-api-wrapper`, `@novasamatech/host-papp`, `@novasamatech/statement-store`, and `@novasamatech/storage-adapter` from `^0.8.5` to `^0.8.6`.

  0.8.6 lands RFC-0007 (PR #205 upstream — derive product entropy from `rootEntropySource`) and a `polkadot-api` bump to `2.1.6` (double-notification fix). The RFC-0007 work changes the on-disk session and secrets schemas:

  - **Session** (`SsoSessions` → `SsoSessionsV2`): dropped the `Option` wrapper on `identityAccountId`, `identityChatPublicKey`, and `ssoEncPubKey` (all now required); appended `rootEntropySource: Bytes(32)` for the host's `host_derive_entropy` handler.
  - **Secrets** (`UserSecrets` → `UserSecretsV2`): dropped `entropy` (now lives on the session as `rootEntropySource`); added the V2 `identityChatPrivateKey: Bytes(32)`.
  - **Graceful-degrade removed.** Old-shape blobs no longer fall back to empty — they now throw at decode. A CLI on 0.8.5 disk state will need to re-pair after the consumer upgrades.

  `host-api` and `host-api-wrapper` had no source changes in 0.8.6 (lockstep version tag only) — `host`, `signer`, and `statement-store` are patch-bumped to signal "tested against 0.8.6" via published peer-dep / catalog resolution; their runtime behavior is unchanged.

  In `@parity/product-sdk-terminal`, the internal codec mirror for `createTestSession` was updated to match the 0.8.6 session and secrets shapes — including the storage-key rename to `*V2` — so synthesized test sessions round-trip cleanly through the real 0.8.6 `SsoSessionManager` / `UserSecretRepository`. No public-API change in any of the four packages.

## 0.3.1

### Patch Changes

- f6bdaaf: **Fix `createSlotAccountSigner` deriving the wrong public key from a 64-byte slot account key.**

  Mobile hosts return `slotAccountKey` as schnorrkel `SecretKey::to_bytes()` material —
  the canonical scalar (32 bytes) concatenated with the nonce (32 bytes). `buildKeypair`
  fed those 64 bytes straight into `@scure/sr25519`'s `getPublicKey`, which expects the
  `to_ed25519_bytes()` form where the scalar is pre-multiplied by the cofactor (×8).
  The mismatch produced a public key — and therefore an address and signatures — that
  did not match the slot account the host allocated, so submissions signed by the slot
  signer were rejected.

  The 64-byte branch now converts the canonical scalar to the cofactor-multiplied form
  before deriving, so the derived key matches the host's slot account. The 32-byte
  mini-secret path is unchanged.

## 0.3.0

### Minor Changes

- dc3a452: **Route transaction signing through `createTransaction`, derive the product-account key, and remove the obsolete `verifiablejs` WASM loader.**

  Transaction signing (`PolkadotSigner.signTx`) now goes through `session.createTransaction` (the host-papp `CreateTransactionRequest`/`CreateTransactionResponse` SSO pair) instead of `session.signRaw({ tag: "Payload" })`. The paired wallet now builds **and** signs the extrinsic from the structured `ProductAccountTransaction`, so:

  - the wallet can **decode and display** the transaction instead of blind-signing opaque bytes, and
  - every signed extension the chain declares — including ones PAPI's PJS adapter doesn't know (e.g. `AsPgas` on Paseo Next v2) — is forwarded verbatim and survives end-to-end.

  `signBytes` is unchanged (still `session.signRaw({ tag: "Bytes" })` for the anti-phishing envelope).

  **Product-account public key.** `createSessionSigner(session, adapter, publicKey?)` and `ProductAccountRef.publicKey` now accept the host-derived **product-account** sr25519 key. PAPI stamps this into the extrinsic's signer address and verifies against it, so it must be the product account's key (`[productId, derivationIndex]`), not the wallet's selected/root account. When omitted, it falls back to the selected account (correct only when they're the same).

  **Bumps `@novasamatech/host-papp`, `@novasamatech/statement-store`, and `@novasamatech/storage-adapter` `^0.7.7` → `^0.8.1`** (resolves `0.8.3`). 0.8 is wire-incompatible with 0.7 and adds `UserSession.createTransaction`.

  ### Breaking changes

  - **Removed the `@parity/product-sdk-terminal/register` entrypoint** (and its `postinstall` WASM patch). It existed only to redirect `verifiablejs`'s browser-only inline WASM to a Node build; host-papp 0.8 no longer depends on `verifiablejs` (its sr25519 primitives are pure JS), so the loader is obsolete. **Migration:** drop any `--import @parity/product-sdk-terminal/register` flag from your `node`/`tsx` invocations — nothing replaces it.
  - **Dropped the `AttestationStatus` type re-export**, which was removed upstream from `@novasamatech/host-papp` in the same release line.
  - **Removed `TerminalAdapterOptions.metadataUrl`** — host-papp 0.8 no longer embeds app metadata in the pairing proposal, so the field had no effect. **Migration:** drop it from `createTerminalAdapter(...)` calls.

## 0.2.1

### Patch Changes

- bdeb144: **Fix transaction signing for chains with runtime-specific signed extensions (e.g. `AsPgas` on Paseo Next v2).**

  `createSessionSigner` / `createSessionSignerForAccount` previously built their `PolkadotSigner` through `getPolkadotSignerFromPjs`, which translates PAPI's signed-extension map into the fixed Polkadot.js payload shape via a hardcoded mapper table covering eight extensions (`CheckGenesis`, `CheckNonce`, `CheckMortality`, `CheckSpecVersion`, `CheckTxVersion`, `ChargeTransactionPayment`, `ChargeAssetTxPayment`, `CheckMetadataHash`). Anything else threw at signing time:

  ```
  PJS does not support this signed-extension: AsPgas
  ```

  This blocked every transaction on Paseo Next v2's Asset Hub — including the `Revive.map_account()` extrinsic that's prerequisite for product-account contract interactions.

  ### How the fix works

  Swaps the PJS bridge for PAPI's own `getPolkadotSigner`. The new flow:

  - PAPI assembles the SCALE-encoded signing payload from the chain's `metadata.extrinsic.signedExtensions` — every extension survives end-to-end as opaque bytes, including extensions PAPI's PJS adapter doesn't know about.
  - Our signer routes those bytes to `session.signRaw({ data: { tag: "Payload", value: <hex> } })` — the tagged-bytes wire route in `@novasamatech/host-papp` that signs payloads verbatim, with no `<Bytes>...</Bytes>` envelope.
  - The mobile wallet signs the bytes as-is; we return the signature to PAPI, which assembles the final extrinsic.

  Arbitrary-byte signing (`signer.signBytes`) still routes through `session.signRaw` with the `Bytes` tag — keeps the anti-phishing wrap, correct for non-extrinsic user data.

  ### Public API

  Unchanged. `createSessionSigner(session, adapter)` and `createSessionSignerForAccount(session, ref)` keep their signatures and return `PolkadotSigner` as before.

  ### What the fix unblocks

  - `Revive.map_account()` and other Paseo Next v2 Asset Hub extrinsics that include the `AsPgas` signed extension.
  - Any future runtime-specific signed extension — the chain's metadata is the source of truth; PAPI hashes whatever the chain declared, the wallet signs whatever PAPI assembled.
  - `playground-cli dot init` on Paseo Next v2 (was blocked on the asset-hub mapping step).

## 0.2.0

### Minor Changes

- 6fc8188: **Fix unhandled promise rejection from `destroy()` when in-flight statement subscriptions are torn down. `destroy()` is now `async` (`Promise<void>`).**

  `destroy()` previously called `lazyClient.disconnect()` in the same tick as `sessions.dispose()`. `disconnect()` synchronously rejects every still-pending request on the substrate client with `DestroyedError("Client destroyed")` — so the fire-and-forget unsubscribe RPCs that `sessions.dispose()` had just queued never got to leave, and any in-flight statement subscribes rejected. Those rejections surfaced as `Statement subscription error: Client destroyed` console.error logs AND as unhandled promise rejections, which propagate up and crash some test runners.

  ### How the fix works

  The lazy-client is wrapped (`wrapLazyClient`) in a transparent proxy that tracks every server-side unsubscribe fired through `getSubscribeFn`'s teardown callback. `destroy()` then runs:

  1. `sessions.dispose()` — synchronous; calls each wrapped subscribe's teardown, which fires the unsubscribe RPC and records a tracking Promise that resolves two microtask hops later.
  2. `await lazyClient.awaitPendingUnsubs()` — `Promise.allSettled` over the tracked Promises. Resolves once each tracked teardown has had its microtask window.
  3. `lazyClient.disconnect()` — calls `substrateClient.destroy()`. By this point the unsubscribe RPCs have flushed into the WebSocket write queue, so no `DestroyedError` rejections fire on the queued requests.

  No `setTimeout` wall-clock guesswork, no `console.error` monkey-patch, no `process.on('unhandledRejection')` global mutation. The two-microtask wait is a scheduling heuristic — not a true completion observer — but it's empirically reliable on Node because the substrate-client's send path is microtask-scheduled, and it removes the global-state hazards of the previous implementation. Pending subscribes (`onSuccess` not yet fired) are cancelled in-band by the underlying `getSubscribeFn` teardown via `cancelRequest()`, which doesn't surface as a rejection.

  ### API change

  `destroy()` now returns `Promise<void>` instead of `void`. Awaiting is recommended (`await adapter.destroy()`) but not required — callers that ignore the return value get fire-and-forget shape. **Marked as `minor`** because the type signature changed (added a return value), even though the change is structurally additive: TypeScript callers ignoring the return continue to type-check.

### Patch Changes

- 6fc8188: **Fix `BadProof` rejection on every transaction submitted via `createSessionSigner` / `createSessionSignerForAccount`.**

  The signer built `PolkadotSigner` via `getPolkadotSigner` with a single callback that funneled both `signBytes` and `signTx` through `session.signRaw`. The mobile wallet's raw-signing interactor wraps incoming bytes with `<Bytes>...</Bytes>` before signing (anti-phishing) — so when polkadot-api invoked the callback for `signTx` with a SCALE-encoded extrinsic payload, the wallet signed the wrapped form and the chain rejected the resulting signature with `BadProof`.

  Switched to `getPolkadotSignerFromPjs` from `polkadot-api/pjs-signer`, which takes separate `signPayload` and `signRaw` callbacks. Tx signing now routes through `session.signPayload` (mobile's payload interactor — no `<Bytes>` wrap, signs the actual extrinsic) and raw-byte signing keeps using `session.signRaw` (anti-phishing wrap intact).

  No public API changes — `createSessionSigner(session, adapter)` and `createSessionSignerForAccount(session, ref)` keep their signatures. Internal routing is the only thing that changed. The two callbacks are extracted as named internal helpers (`makeSignPayloadCallback`, `makeSignRawCallback`) so the path the bug was on can be exercised directly. Full end-to-end tx signing roundtrip is still gated on the manual smoke test (`packages/terminal/manual-tests/qr-pair-and-sign-tx.mjs`) since CI cannot exercise a real phone.

  Bundle size impact: `dist/index.js` grows from ~10.7 KB to ~19.4 KB. The increase is the metadata-decoder helpers required by the PJS adapter to translate PAPI's signer payload contract into the wire format host-papp expects, plus the now-named callback helpers (kept top-level rather than inlined for testability). `polkadot-api/pjs-signer` itself is externalized.

## 0.1.0

### Minor Changes

- 646d591: **New package: `@parity/product-sdk-terminal` — QR-code login and signing for CLI/Node.js apps.**

  The dev-utility / CLI escape hatch in the `product-sdk` family. Same protocol surface as the in-host SDK packages, but runs in plain Node so a developer can sign with their phone from a terminal — deploy scripts, contract publishers, attestation tools, indexers, scheduled jobs.

  Wraps `@novasamatech/host-papp` with Node-compatible adapters: file-based session storage in `~/.polkadot-apps/`, a `ws-provider` transport, an ESM loader hook that redirects `verifiablejs`'s inline-WASM bundle to its `pkg-nodejs` build.

  ### Public surface

  - `createTerminalAdapter({ appId, metadataUrl, endpoints?, hostMetadata?, storageDir? })` — builds the adapter wired up to file storage + WebSocket. Synchronous; returns a `TerminalAdapter` (extends `PappAdapter`).
  - `createSessionSigner(session, adapter)` — `PolkadotSigner` for the session's default account. Use this for ~all CLI flows.
  - `createSessionSignerForAccount(session, { productId, derivationIndex })` — escape hatch for non-default sub-accounts or a `productId` that differs from the adapter's `appId`.
  - `waitForSessions(adapter, timeoutMs?)` — resolves with persisted sessions (loaded asynchronously from disk) or `[]` after the timeout.
  - `renderQrCode(data, options?)` — Unicode half-block QR code suitable for `console.log`.
  - `createNodeStorageAdapter(appId, storageDir?)` — file-based `StorageAdapter`. Wired in by `createTerminalAdapter`; exposed for advanced setups.
  - Re-exports the `host-papp` types consumers need: `PappAdapter`, `HostMetadata`, `AttestationStatus`, `PairingStatus`, `UserSession`, `StoredUserSession`, `SigningPayloadRequest`, `SigningRawRequest`, `SigningPayloadResponse`.

  ### Setup

  The `host-papp` SDK depends on `verifiablejs` whose default entry inlines WASM (browser-only). Pass the register hook via `--import` to redirect to the Node-compatible build:

  ```bash
  node --import @parity/product-sdk-terminal/register app.js
  tsx --import @parity/product-sdk-terminal/register app.ts
  ```

  ### Testing helpers — `@parity/product-sdk-terminal/testing`

  `createTestSession({ appId, storageDir, ... })` writes a synthesized SCALE-encoded session to disk that round-trips through the real `host-papp` session repositories. Lets E2E tests cover session-discovery, persistence, and logout flows without needing a real phone.

  The mirrored on-disk codec is _not_ part of `host-papp`'s public API — an interop test (`testing.interop.test.ts`) loads a synthesized session through the real repositories on every run, and fails loudly if upstream's format drifts.

  ### Requires

  - Node ≥21 (relies on the global `WebSocket` exposed by `@polkadot-api/ws-provider@0.9`).

  ### Not yet covered

  - The on-chain attestation / allowance refresh flow. A paired session's allowance eventually expires and currently requires re-pairing. Tracked as a follow-up.
  - A QR-pair → phone-signs → statement-store roundtrip in CI. The `--import` smoke test covers loader-hook resolution; everything past that needs a real phone.

### Patch Changes

- Updated dependencies [646d591]
  - @parity/product-sdk-logger@0.1.1
