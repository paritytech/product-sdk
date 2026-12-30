# @parity/product-sdk-individuality

## 0.13.4

### Patch Changes

- Updated dependencies [8eb036c]
- Updated dependencies [f86a094]
- Updated dependencies [a9b8cec]
- Updated dependencies [59800cd]
  - @parity/product-sdk-descriptors@0.19.0
  - @parity/product-sdk-host@0.39.0
  - @parity/product-sdk-tx@0.5.18

## 0.13.3

### Patch Changes

- Updated dependencies [23b541c]
  - @parity/product-sdk-descriptors@0.18.0
  - @parity/product-sdk-host@0.38.1
  - @parity/product-sdk-tx@0.5.17

## 0.13.2

### Patch Changes

- aa611e6: Error messages and docs spell the name `dotNS`.
- Updated dependencies [d696841]
  - @parity/product-sdk-host@0.38.0
  - @parity/product-sdk-tx@0.5.16

## 0.13.1

### Patch Changes

- Updated dependencies [c4549a8]
- Updated dependencies [a491a41]
- Updated dependencies [e2e4762]
- Updated dependencies [89b0232]
  - @parity/product-sdk-descriptors@0.17.0
  - @parity/product-sdk-host@0.37.2
  - @parity/product-sdk-tx@0.5.15

## 0.13.0

### Minor Changes

- 1942f05: Game sign-up now supports People runtimes with or without a play deposit. Older runtimes keep the deposit route.

  On runtimes without a deposit, only active players can sign up through the account route. Eligible lite users can still use the lite route. If neither route is available, `readGameSeat` reports `ineligible` rather than `unfunded`, and `registerForGame` returns that outcome without signing.

  `readGameSignUpRequirement` reports `NotActivePlayer` for accounts that can't use the account route because they aren't active players. This blocker doesn't apply to lite sign-up. If the chain returns `NotActivePlayer`, `registerForGame` doesn't retry.

  **Migration**

  - Handle `null` before doing arithmetic with `SignUpFunds.deposit`, `GameSeat.required`, `SeatFacts.required`, or the return value of `seatRequired`. `null` means the runtime has no play deposit.
  - Add an `ineligible` case to exhaustive switches over `SeatPath` or `RegisterForGameOutcome.kind`, and a `NotActivePlayer` case for `SignUpBlocker.tag`.
  - If you construct `SignUpFundsChain` by hand, provide the `PolkadotClient` at `raw.individuality` instead of supplying a typed `Game.PlayDepositAmount` query. `fromPapi` and `@parity/product-sdk-chain-client` already provide it.

- 02dfeae: **Personhood, registration, claim and game sign-up reads work on People runtimes before and after `Score.Participants` gained `newly_recognized`, and a newly recognized player enters the prize draws with `Account` VRFs.**

  People runtimes built from individuality-community#270 on store a recognized participant as `Recognized { id, newly_recognized }` where older ones store `Recognized(id)`. PAPI's typed API rejects either set of descriptors against the other runtime, so `readPersonhoodState`, `readRegistrationEligibility`, `readClaimEligibility`, `readGameSignUpRequirement`, `readLiteSignUpRequirement`, `readGameSeat`, `registerForGame` and `watchParticipant` failed with `Incompatible runtime entry Storage(Score.Participants)` on the new runtime. They now read `Score.Participants` through the raw client's unsafe API and accept both shapes, with any descriptors.

  - `PersonhoodParticipant` has `newlyRecognized`: `true` from the player's `Score.register` until the game next sets their attendance, and always `false` on an older runtime.
  - The new runtime takes either draw-entry variant from a newly recognized player, who may not be able to build the `Alias` ring proofs yet. `readGameSignUpRequirement` and `readLiteSignUpRequirement` return `variant: "Account"` for such a player, so `registerForGame` enters them with VRF tickets. They return `"Alias"` for a newly recognized player who cannot mint `Account` VRFs: an alias registrant, or a `keyType` other than `sr25519`.

  Migration:

  - `IndividualityChain`, `RegistrationEligibilityChain`, `ClaimChain`, `SignUpChain` and `ParticipantWatchChain` now read `Score.Participants` from `raw.individuality.getUnsafeApi()` instead of `individuality.query.Score.Participants`. `fromPapi(client, api)` and `@parity/product-sdk-chain-client` already put the `PolkadotClient` there. A chain built by hand needs the client under `raw.individuality`.
  - `PersonhoodParticipant` has a required `newlyRecognized` field, so a participant built by hand for `derivePersonhoodState` or `readyToRegister` needs it.
  - `RawRecognition.value` is `bigint | { id: bigint; newly_recognized: boolean }`.

### Patch Changes

- Updated dependencies [f8afa6f]
  - @parity/product-sdk-descriptors@0.16.0
  - @parity/product-sdk-host@0.37.1
  - @parity/product-sdk-tx@0.5.14

## 0.12.0

### Minor Changes

- 9a82d4a: **Game sign-up reads and `registerForGame` work on People runtimes before and after the `Game.Players` registration enum, and report a player who unregistered from the game.**

  People runtimes built from individuality-community#254 on replace a player's `registered: bool` with `registration: NotRegistered | Registered | Unregistered`. PAPI's typed API rejects either set of descriptors against the other runtime, so `readGameSignUpRequirement`, `readLiteSignUpRequirement`, `readGameSeat`, `registerForGame`, `readCurrentGame` with `players` and `watchPlayer` failed with `Incompatible runtime entry Storage(Game.Players)` on the new runtime. They now read `Game.Players` through the raw client's unsafe API and accept both shapes, with any descriptors.

  - A player who left the running game with `Game.unregister` cannot sign up again until it ends. The sign-up reads report this as the `UnregisteredFromGame` blocker, which stops the extrinsic. `readLiteSignUpRequirement` reports it instead of `AlreadyPlaying`, as it does for `AlreadyRegistered`.
  - `readGameSeat` sets `unregisteredFromGame: true` for such a player, and `registerForGame` returns `{ kind: "unregistered-from-game", seat, report }` without signing anything. A sign-up the chain rejects with `UnregisteredFromGame` is not retryable.
  - `readCurrentGame` with `players` returns `{ tag: "Unregistered" }` when no key is registered, none failed to read, and one has unregistered.
  - `toPlayerRegistrationState` decodes either `Game.Players` shape to `"NotRegistered" | "Registered" | "Unregistered"`.

  Migration:

  - `GamePlayersChain`, `SignUpChain` and `PlayerWatchChain` now read `Game.Players` from `raw.individuality.getUnsafeApi()` instead of `individuality.query.Game.Players`. `fromPapi(client, api)` and `@parity/product-sdk-chain-client` already put the `PolkadotClient` there. A chain built by hand needs the client under `raw.individuality`.
  - `PlayerRecord` from `watchPlayer` is `{ registration: "NotRegistered" | "Registered" | "Unregistered" }`; read `record.registration === "Registered"` where you read `record.registered`.
  - `SignUpBlocker` gains `UnregisteredFromGame`, `PlayerRegistration` gains `Unregistered`, and `RegisterForGameOutcome` gains `unregistered-from-game`. An exhaustive `switch` over any of them needs the new case.
  - `GameSeat` has a required `unregisteredFromGame` field, so a seat built by hand for `registerForGame`'s `seat` option needs it.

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
  - @parity/product-sdk-errors@0.3.0
  - @parity/product-sdk-tx@0.5.13

## 0.11.9

### Patch Changes

- Updated dependencies [e686f3f]
  - @parity/product-sdk-host@0.36.0
  - @parity/product-sdk-tx@0.5.12

## 0.11.8

### Patch Changes

- Updated dependencies [73fbe82]
- Updated dependencies [73fbe82]
  - @parity/product-sdk-host@0.35.0
  - @parity/product-sdk-tx@0.5.11

## 0.11.7

### Patch Changes

- Updated dependencies [705abbd]
- Updated dependencies [705abbd]
- Updated dependencies [705abbd]
  - @parity/product-sdk-host@0.34.0
  - @parity/product-sdk-tx@0.5.10

## 0.11.6

### Patch Changes

- Updated dependencies [5dab257]
  - @parity/product-sdk-host@0.33.0
  - @parity/product-sdk-tx@0.5.9

## 0.11.5

### Patch Changes

- Updated dependencies [a708cb6]
  - @parity/product-sdk-host@0.32.0
  - @parity/product-sdk-tx@0.5.8

## 0.11.4

### Patch Changes

- Updated dependencies [a413d28]
- Updated dependencies [a413d28]
  - @parity/product-sdk-host@0.31.0
  - @parity/product-sdk-tx@0.5.7

## 0.11.3

### Patch Changes

- Updated dependencies [f33ca4f]
- Updated dependencies [f33ca4f]
  - @parity/product-sdk-host@0.30.1
  - @parity/product-sdk-tx@0.5.6

## 0.11.2

### Patch Changes

- Updated dependencies [f508532]
  - @parity/product-sdk-host@0.30.0
  - @parity/product-sdk-tx@0.5.5

## 0.11.1

### Patch Changes

- Updated dependencies [e9bfd25]
  - @parity/product-sdk-host@0.29.0
  - @parity/product-sdk-tx@0.5.4

## 0.11.0

### Minor Changes

- 45dc779: Add game registration in one call, so every product that signs players up for the weekly game (the game's app and chat, the personhood product) runs the same steps and gives the same answers.

  - `registerForGame(chain, capabilities, options)` reads the seat, binds the lite alias when the free route needs it, decides the prize-draw entries at the best block, then hands the call, signed under the origin its route needs, to a `submit` capability. Registration is judged by the chain's clock, and the sign-up resolves at the best block unless `waitFor: "finalized"` is asked for. The draws never block the sign-up: a draw that is not open yet, or a read that fails, costs the tickets, and the outcome says why. An abort before the broadcast sends nothing.
  - Every outcome, and every `GameRegistrationError`, carries a report and names the step that failed and whether a retry can help; `registrationRetryDelay` gives the backoff. A declined signature is never asked for again. A failure's `code` is always a name (the chain's error name, or one of `GameRegistrationOwnCode` such as `Timeout`, `Network` or `HostRefused`), never free text; what the error said is in `message` and `cause`.
  - `readGameSeat` and the pure `deriveSeat` give the route (`returning`, `free`, `deposit` or `unfunded`), so every product shows the same answer.
  - `bindGameSeat` runs the bind on its own: a current binding and a bind that cannot succeed ask for no proof, the `Game.LiteInvites` pin is checked before it goes out, and a bind no block holds within `timeoutMs` fails with `landingUnknown`.
  - `GAME_PRODUCT_NAME`, `GAME_ACCOUNT_INDEX` and `gameProductId` name the game account in one place.
  - The new `@parity/product-sdk-individuality/host` entry builds the capabilities from a host with `hostGameRegistrationCapabilities({ tld, accountIndex? })`, submitting through `@parity/product-sdk-tx`; `accountIndex` defaults to `GAME_ACCOUNT_INDEX`. It finds the personhood keys by chain and collection id, whatever pallet index the host lists them under, so no index is hard-coded. The main entry imports neither. The umbrella reaches it as `@parity/product-sdk/individuality/host`.

### Patch Changes

- 45dc779: **Reads no longer fail with `Block 0x… is not pinned` after the host reconnects.**

  The reads in this package pin a finalized block and read at its hash. When the host loses its chain connection, for example while an iOS app is in the background, PAPI starts a new follow and forgets the old blocks. A read still running at one of them failed with `is not pinned (stop-storage)`. PAPI retries reads that don't name a block, but not reads at a fixed hash.

  Such a read now pins again and runs at the new block, up to three runs in all. If pinning again returns the block that was dropped, it returns the error instead.

  - If you pass a block with `at: { blockHash, blockNumber }`, the read stays on it and returns the error instead of moving to a new block.
  - Every value in a result still comes from one block.

- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
- Updated dependencies [45dc779]
  - @parity/product-sdk-host@0.28.0
  - @parity/product-sdk-tx@0.5.3

## 0.10.0

### Minor Changes

- c712386: Add `PeopleAirdrops` support, so any product can enter a person in the recurring People-chain prize draws (Humanity's Daily Dollar) without its own copy of the chain logic.

  - `readPeopleAirdropsStanding(chain, { account })` reads every `PeopleAirdrops` draw on chain at one block and, for each, whether the account's airdrop alias is registered (through the derived slot) and has won. Other schedulers' draws in `Airdrop.Events` (the weekly game's) are skipped.
  - `readPeopleAirdropsSigning(chain, { account })` says which `withAsPerson` origin a registration needs now: `Bound` (the account's signature is enough), `Revised` (the ring moved on, so a fresh proof for the binding's context), `Unbound` (bind with `People.set_alias_account` first), `OtherContext` or `RingUnavailable`.
  - `peopleAirdropsRegisterCalls(chain, eventIds)` builds the `PeopleAirdrops.register` calls, chunked to the runtime's `MaxRegisterBatch` (falling back to 16), with duplicates dropped and non-`PeopleAirdrops` ids refused.
  - `derivePeopleAirdropsSlot(eventId, salt, alias)` is the slot derivation on its own.

## 0.9.0

### Minor Changes

- dde3b0d: **Person-origin signing follows the pipeline the hosts encode, and the game's prize draws are open to recognized players.** Both are People runtime 3004000.

  The runtime now declares two transaction-extension pipelines: version 0, the plain one a signed V4 extrinsic rides, and version 1, which carries `AsPerson`, `ScoreAsParticipant`, `PeopleLiteAuth` and the rest of the origin extensions. `readExtensionPipeline` used to refuse any blob that declared more than one version, so every `withAsPerson`, `withScoreParticipant`, `withLiteAlias` and `buildLiteAliasBindTx` call threw against the live chains. It now reads the highest declared version, the rule the Rust host core encodes with, and the signer wrappers fill the slots PAPI 2.x leaves out (it only knows version 0) with the chain's own defaults before hashing the implication. The pinned lite-bind extrinsic opens with extension version 1 and carries `CheckMetadataHash`.

  `AirdropVrfs::Alias` is buildable: the chain verifies each draw proof in the product context `product/<product_name>.<tld>/<event_id>` (`Game.product_name` is `dim2`), which is what a host mints for `createRingVRFProof(peopleKey, { productId, suffix: Raw(eventId) }, peopleRing(genesis), message)`. New `mintAliasAirdropVrfs(signer, { eventIds, registrant, productId })` returns `{ proofs, ringIndex, revision }`, signing the registration entry (`1u8 ++ account_id` or `0u8 ++ alias`), checking the returned context against the one derived offline, and refusing proofs that disagree on the ring revision. `signUpWithAccountTx` and `signUpWithLiteInviteTx` take that value in `airdrops` beside the account VRFs.

  Breaking: the `AliasVrfsUnavailable` blocker is gone. A recognized player now reads `canEnterDraws: true` with `variant: "Alias"`; whether the calling product may use the People member key is the host's grant decision and surfaces from the mint, not from the requirement read. `NotSr25519` applies to the `Account` variant only.

- dde3b0d: **Moves the SDK to polkadot-api 3.** Breaking for every caller that signs.

  PAPI 3 replaced the `PolkadotSigner` with a `TxCreator`, which receives one payload holding the call, every transaction extension, the pipeline version those extensions belong to, and the runtime metadata. Every signer the SDK builds or accepts is now a `CommonSignerTxCreator` from `@polkadot-api/signers-common`: `getProductAccountSigner` and `getLegacyAccountSigner` in host, `SignerManager.getSigner`, `seedToAccount` and the key manager in keys, `createDevSigner` in tx, the session, slot-account and allowance signers in terminal, and the signers `resolveSigner` returns in auth. `submitAndWatch`, `batchSubmitAndWatch` and contract calls take it unchanged. A PAPI transaction is now submitted with `createSubmitAndWatch` or `createAndSubmit`, fees are estimated with a creator such as `getFakeTxCreator(address)`, and the transaction events `signed` and `txBestBlocksState` are now `created`, `inBestBlock` and `notInBestBlock`. The `TxEvent` type in tx follows.

  `withAsPerson`, `withLiteAlias` and `withScoreParticipant` now wrap a `TxCreator`. They fill the standard extensions with the PAPI 3 enhancers, write their origin extension, and hand the inner signer the pipeline version that carries it, so the host is told the version the proof was built for instead of inferring one. This replaces the slot filling that worked around PAPI 2 only knowing pipeline version 0. A fee estimate through a wrapper is priced as a plain account transaction and never requests a proof.

  Host exports `createHostTxCreator`, also published as the transport-free subpath `@parity/product-sdk-host/tx-creator`, which terminal uses for the paired-phone signer. The `txExtVersion` signer option is now the version used when the transaction names none.

  Terminal moves to `@novasamatech/host-papp`, `statement-store` and `storage-adapter` 0.12.0, and host to `@novasamatech/host-api-wrapper` 0.12.0, the releases built for PAPI 3. `@novasamatech/statement-store` 0.12.0 still depends on `@novasamatech/sdk-statement` 0.6.0, which pulls a private copy of polkadot-api 2 into the install. The descriptors are regenerated with the PAPI 3 CLI.

  Cloud Storage keeps working with `@parity/bulletin-sdk` 0.3.0 through a shim that maps its `signSubmitAndWatch` onto `createSubmitAndWatch`, to be removed when a PAPI 3 build ships.

  The `paseo-asset-hub` and `previewnet-asset-hub` descriptors follow `next-asset-hub-paseo` 3004000, and `previewnet-asset-hub` takes the new genesis of the reset Previewnet Asset Hub. That runtime drops the `Result` wrapper from `ScarcityApi.metadata_batch` and `NftClaimsApi.preview_mints`, which now return their list directly and reject an oversized batch at decode (128 queries for `metadata_batch`, 32 for `preview_mints` on `next-asset-hub-paseo` 3004000). `NftsChain` and `NftsInstancesChain` follow, so a hand-built chain answers those calls with a bare list. `getInstanceDisplays` no longer re-chunks on a `TooLarge` refusal, and `previewClaim` sends one `preview_mints` call per 32 collections, the bound the runtime enforces.

  Every nfts read now holds the blocks it pins until it settles, through the optional `hodlBlock` that `BlockSource` gains and a PAPI client already has. A finalized block was unpinned as soon as a newer one was finalized, so a read that spanned that moment failed inside a container with "is not pinned", because the host serves no archive methods to fall back to.

### Patch Changes

- @parity/product-sdk-utils@0.2.1

## 0.8.0

### Minor Changes

- 133451f: Let a read address its block the way PAPI's `at` does. `readSignUpFunds`,
  `readGameSignUpRequirement`, `readLiteSignUpRequirement` and `readAirdropDraw`
  take `at: "finalized" | "best" | BlockSnapshot`. Every nfts read that took a
  snapshot as `at` takes the same, and `getClaims` also takes it as
  `individualityAt` for its People read. `"finalized"` stays the default.

  The raw clients these reads take, `raw.individuality` and `raw.assetHub`, are
  now `BlockSource`, the part of PAPI's `PolkadotClient` they use, so they name
  `getBestBlocks` next to `getFinalizedBlock`. Every `PolkadotClient` has both, so `fromPapi` and
  `getChainAPI` callers change nothing. A hand-built raw client needs
  `getBestBlocks` added. `FinalizedBlockSource` stays as a deprecated alias.
  `BlockSnapshot` names the pinned block, and `FinalizedSnapshot` stays as an
  alias of it.

## 0.7.0

### Minor Changes

- 41d7ee8: **Hash an NFT claim credit offline: `creditHash`.**

  `creditHash({ gameIndex, round, attester, attestee })` returns the credit one attestation awards, the preimage the game pallet hashes, pinned against the two vectors of the pallet `nft_claim_credit_spec` test. `readCreditCandidates` uses it to name the credits a player could earn.

  Reading the claims the chain has awarded, with the proof a mint needs, belongs to `@parity/product-sdk-nfts`, see #329.

- 41d7ee8: **Mint airdrop VRFs without a host: `localAirdropVrfSigner` in a new `testing` subpath.**

  `localAirdropVrfSigner(secretKey)` from `@parity/product-sdk-individuality/testing` is an `AirdropVrfSigner` over an sr25519 secret key held in memory, so a script can call `mintAccountAirdropVrfs` and sign up for the game with no host. It signs the transcript the airdrop pallet verifies, which `vrf.sign` from `@scure/sr25519` cannot express, and refuses a transcript whose `signer` item names another key. Its signatures are pinned against the VRF of `@scure/sr25519` on the one transcript both can express.

  It is for development only and never ships from the main entry. A hosted product keeps signing through the host. `@parity/product-sdk/testing` re-exports it.

  The package now depends on `@noble/curves` and `@scure/sr25519`, which only the `testing` entry imports.

- 41d7ee8: **Build the game report and offboard calls: `reportTx` and `offboardTx`.**

  `reportTx(chain, { fullReport })` builds `Game.report` from `"Person" | "NotPerson"` votes, one list per round in group order with the reporter left out. `offboardTx(chain)` builds `Game.offboard`. Both return the unsigned PAPI transaction, like `claimPrizeTx`, so submission stays with `@parity/product-sdk-tx`.

  Sign both with `withScoreParticipant(signer)`, which dispatches them fee-free from an account with no balance. The `signUpWithAccountTx` docs now say the same origin serves a returning player signing up again.

  Offboarding a `Recognized` player suspends their personhood permanently, which the `offboardTx` docs spell out.

- 41d7ee8: **Expose the participant record behind a resolved personhood state.**

  The `Resolved` arm of `PersonhoodResult` now carries `participant`, the decoded `Score.Participants` record the state was derived from, or `null` when the account has none. It holds the fields the state and the metrics summarize away: the streak, the attendance history, the recognition, `lastAttendedGame` and whether personhood was reached, so a product no longer reads the entry a second time to get them.

  `PersonhoodParticipant` also gains `hasEverReachedPersonhood`, which stays `true` after the score falls back below the threshold, decoded from the new `has_ever_reached_personhood` member of `RawParticipant`.

  **Breaking for implementors.** `participant` is a required member of the `Resolved` arm, `hasEverReachedPersonhood` of `PersonhoodParticipant`, and `has_ever_reached_personhood` of `RawParticipant`, so hand-built values and test doubles must add them. Callers are unaffected, and values decoded by `toPersonhoodParticipant` from a real `Score.Participants` read already carry them.

- 41d7ee8: **Read the roster of the running game: player indices, group members, communication identifiers and credit candidates.**

  - `readPlayerIndices(chain, { player })` reads `Game.PlayerToIndex`, one index per round.
  - `readGroupMembers(chain, { round, ownIndex, playerCount, maxGroupSize })` resolves every occupied seat of one group through `Game.IndexToPlayer`.
  - `readCommunicationIdentifier(chain, { account })` reads the 65-byte key an account registered at sign-up from `Game.CommunicationIdentifiers`.
  - `readCreditCandidates(chain, { attestee })` reads the game and the roster at one block and names every credit the attestee could earn, one per co-player per round, hashed with `creditHash`. Matching them against the claims `@parity/product-sdk-nfts` reads, see #329, separates the awarded credits from the pending ones.
  - `numberOfGroups` and `groupSeats` are the pure group arithmetic of the pallet, empty seats included.

  The roster exists from the end of the shuffle until `PlayerProcess::Step2ClearIndices` drains it, so `CurrentGame` now carries `playerCount`, read from the game state, which is `null` outside that window. Read the game first, and cache the candidates if they have to outlive it.

  **Breaking for implementors.** `playerCount` is a required member of the exported `CurrentGame` interface, so hand-built values and test doubles must add it. Callers are unaffected.

- 41d7ee8: **Read what a game sign-up costs: `readSignUpFunds`.**

  `readSignUpFunds(chain, { account, tx })` returns the parts of the cost at one pinned finalized block: `deposit` from `Game.PlayDepositAmount`, the free balance from `System.Account`, and `estimatedFee` for the sign-up transaction passed as `tx`, or `null` without one. It also returns the token `decimals` and `symbol` the chain spec publishes, `null` where it publishes none. How much headroom to demand on top is product policy, so no total is given.

  The deposit applies to a new or archived player only, and the fee is refunded on success but needed up front. Neither applies under `withScoreParticipant`.

  The estimate passes `VerifyMultiSignature` as `Disabled`. Estimating a sign-up on the individuality chains with plain `getEstimatedFees` fails with `Missing VerifyMultiSignature signed extension`, because the host fills that extension when it signs.

- 41d7ee8: **Watch the game, a registration and a participant record at the best block.**

  - `watchCurrentGame(chain, onValue, onError)` follows `Game.Game`, decoded by `toCurrentGame`, and is `null` between games.
  - `watchPlayer(chain, { player }, onValue, onError)` follows `Game.Players`, and is `null` for a player with no record.
  - `watchParticipant(chain, { player }, onValue, onError)` follows `Score.Participants`, decoded by `toPersonhoodParticipant`.

  Each returns the function that stops it, and passes the best block the value was read at. A value that fails to decode goes to `onError` and the watch keeps running, while a failed subscription goes to `onError` as a `ProductIndividualityError` and ends. PAPI emits once per best block whether or not the value changed, so a watch only delivers a value that differs from the last.

  The contracts are `CurrentGameWatchChain`, `PlayerWatchChain` and `ParticipantWatchChain`, which a client from `getChainAPI` or `fromPapi` satisfies as it is.

## 0.6.0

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
  - @parity/product-sdk-utils@0.2.0

## 0.5.0

### Minor Changes

- a85b489: **`buildLiteAliasBindTx` encodes the lite sign-up's bind leg entirely client-side.**

  `PeopleLite.set_alias_account(account, valid_at_block)` under
  `PeopleLiteAuth::AsLiteAliasWithProof` is an unsigned V5 _general_ extrinsic —
  origin `None`, no signature — so it cannot ride a `PolkadotSigner`, and until
  now the only way to assemble it was the host's `createTransaction`. With the
  extension pipeline read from the chain's own metadata the SDK now builds the
  whole extrinsic itself: every extra takes the value a general transaction needs
  (`RestrictOrigins` enabled, `VerifyMultiSignature` disabled, immortal era,
  zero nonce and tip, every origin `Option` slot `None`), the ring-VRF proof is
  requested over the implication after `PeopleLiteAuth` — never chosen by the
  caller — and the result is finished bytes for any raw submit, plus the proof's
  ring coordinates for logging. `valid_at_block` is the chain's best block at
  build time; `account` is a plain call parameter, which is what lets the
  personhood product vouch for another product's account.

  ```ts
  const { transaction } = await buildLiteAliasBindTx(chain, {
    account,
    createProof: (message) =>
      accounts.createRingVRFProof(
        liteKeyHandle,
        scoreContext,
        litePeopleRing(genesis),
        message
      ),
  });
  await client.submit(`0x${bytesToHex(transaction)}`);
  ```

  The byte layout (`compact(len) ++ 0x45 ++ extensionVersion ++ extras ++ call`)
  reproduces the encoding verified live on previewnet (spec 1000036) as the first
  of the two lite sign-up transactions, and the tests pin it byte for byte
  against the previewnet and paseo metadata. Chains whose `PeopleLiteAuth`
  predates the deployed field list (devnet) are a loud error, not a plausible
  wrong encoding. Nothing here chooses a chain, a product id or a context: run
  `readScoreContext` first and stop on `NotProductDerived`, and skip the leg when
  `PeopleLite.AccountToAlias` already holds the binding.

  Two paths now reach this leg: `withLiteAlias({ tag: "AliasWithProof" })` has the
  host assemble the envelope, and this builder assembles it client-side. Prefer
  the builder unless you want the host to own the envelope, because it removes the
  dependency on per-host `createTransaction` behaviour. Both remain supported.

- a85b489: **The free lite sign-up: `readLiteSignUpRequirement` decides, `signUpWithLiteInviteTx` builds.**

  `Game.sign_up_with_account_lite_invite(account, identifier_key, airdrops)` is the
  `Pays::No`, deposit-free game sign-up a lite person's bound account submits —
  signed by that account under `withLiteAlias({ tag: "AliasWithAccount" })`.
  `signUpWithLiteInviteTx(chain, { account, identifierKey, airdrops, airdropsScheduled })`
  builds it unsigned with the same width and count guards as the account sign-up.

  `readLiteSignUpRequirement(chain, { account, liteMemberKey?, tld? })` is
  `readGameSignUpRequirement` plus the lite gates, all at one pinned block. Its
  blockers are the new `LiteSignUpBlocker` — a union of the existing
  `SignUpBlocker` (which is unchanged, so exhaustive consumers of the account read
  keep compiling) and nine lite arms: `AliasNotBound` (the proof-authorized
  `PeopleLite.set_alias_account` bind leg has not run), `AliasBoundElsewhere` (the
  binding exists outside `Score.score_context`), `StaleAlias` (the binding was
  proven at a ring revision older than `Members.Root`, which the signed leg
  rejects as `Custom(172)`), `AnotherAccountInvited` (the forever
  `Game.LiteInvites` pin names a different account — carried in the blocker so a
  UI can say which), `AlreadyPlaying` (a `Game.Players` entry exists, which
  `sign_up_inner` rejects for an invited sign-up whatever its `registered` flag
  says, so a returning player uses `signUpWithAccountTx`),
  `AccountIsALitePerson` (the account is itself a lite person),
  `AccountIsAStatementAccount` (the account is some alias's statement account,
  which `sign_up_inner` rejects before it reaches either of the gates above),
  `NotLiteMember` (the supplied member key is not an `Included` lite ring
  member), and `ContextNotProductDerived` (the chain's score context is not
  product-derived, so no stock host can mint the proof). Every lite arm blocks the
  sign-up itself; the draw-only split carries over from the account read
  unchanged.

  ```ts
  const req = await readLiteSignUpRequirement(chain, {
    account,
    liteMemberKey,
  });
  if (req.ok && req.value.canSignUp) {
    const tx = signUpWithLiteInviteTx(chain, {
      account,
      identifierKey,
      airdrops,
    });
    await submitAndWatch(
      tx,
      withLiteAlias(signer, { tag: "AliasWithAccount" })
    );
  }
  ```

  The new `LiteSignUpChain` contract (`PeopleLite.AccountToAlias`,
  `PeopleLite.LitePeople`, `Game.LiteInvites`, `Game.StmtAccountToAlias`, `Members.Members`,
  `Members.Root`, the sign-up call) is satisfied by paseo and previewnet; devnet predates it.

  The read also resolves the score context, so it carries the same suffix
  overloads as `readScoreContext`: previewnet resolves it from `Score.Suffix`,
  and paseo publishes no suffix at all, so it needs `tld`. Passing a client that
  cannot resolve one, with no `tld`, does not compile. TLDs, product ids and the
  65-byte communication key stay caller-supplied throughout.

## 0.4.0

### Minor Changes

- 5613196: **Product-scoped proof contexts and personhood ring locations, as pure helpers.**

  Every context a host will sign under, and every context a product-derived runtime
  accepts, is `blake2b-256("product/" ++ productId ++ "/" ++ suffix)` with the
  RFC-0024 `Index`/`Raw` suffix expansion. `productContext(productId, suffix)`
  computes it offline, `contextSuffixBytes` exposes the expansion, and
  `personhoodContext(tld, name)` enumerates the five contexts the personhood
  product owns (`PERSONHOOD_CONTEXT_INDEX`) — needed because two of them never
  reach metadata. Product ids are always full DotNS ids (`"peopl.test"`,
  `"dim2.dot"`): the TLD belongs to the network and is never defaulted.

  `peopleRing(genesis)` and `litePeopleRing(genesis)` build the two personhood
  `RingLocation`s (the space-padded `CollectionId`s from `ringCollectionId`),
  structurally compatible with `@parity/product-sdk-host` without depending on it.

  `readScoreContext(chain)` reads `Score.score_context` and checks it equals
  `personhoodContext(<network suffix>, "score")`. A runtime publishing a literal
  context (which no stock host can mint) answers `NotProductDerived` on the ok
  channel, so proof-building flows stop before the chain rejects the transaction
  with nothing local to read.

  Where the network suffix comes from is part of the chain's type, not a runtime
  fallback: `NetworkSuffixChain` for the Root-settable `NetworkSuffix.NetworkSuffix`
  storage that individuality-community#20 introduced (read at a pinned block, since
  Root can move it), `LegacySuffixChain` for the `Score.Suffix` constant it
  replaced, and a `tld` option for a runtime with neither — which is every
  production runtime, since that pallet is testnet-only. A chain that can offer no
  suffix and no `tld` is a compile error rather than a runtime disappointment.
  `runScoreContextRead` is the throwing variant, so a composing read can run it
  against a block it already pinned instead of pinning a second one.

  First piece of the lite-personhood sign-up flow (product-sdk#286): consolidates
  the derivations dim2 and humanity each hand-roll today, pinned by the same
  vectors (previewnet's published constants, both collection ids).

- 5613196: **Full-personhood registration: `Score.register` builders, the readiness read, and `withScoreParticipant`.**

  The step after the score is in. `registerMessage(account)` pins the byte-exact proof-of-ownership contract — `"pop register using" ++ account`, a raw 50-byte concatenation, never SCALE — and `registerPersonhoodTx(chain, { memberKey, proofOfOwnership })` builds `Score.register(Some((member_key, sig)))` from it, width-checked (32-byte Bandersnatch member key, 64-byte plain signature). The pair is caller-supplied and opaque: only the personhood product's own host session can mint it (`registerRingVrfKey(Index(0), peopleRing)` + `ringVrfSign`), so the builder never tries, which lets the same code serve a cross-product handoff and a future single-product path unchanged. `readRegistrationEligibility` folds `Score.Participants` and `Score.PersonhoodThreshold` — a storage item on a session schedule, not a constant — at one pinned block into `readyToRegister`, also exported as the pure predicate.

  `withScoreParticipant(signer)` is the third signer on the origin-extension machinery `withAsPerson` and `withLiteAlias` share: it sets `RestrictOrigins`, reads the nonce back out of the `CheckNonce` slot PAPI filled, and writes `ScoreAsParticipant(Some(nonce))` — fee-free dispatch from a 0-balance participant account. No caller-supplied nonce, same as the siblings: the chain checks the extension's nonce against `CheckNonce`, and reading it back is what makes disagreement impossible. Encoding round-trips through the chain's own metadata, which is load-bearing here too: the extension is a newtype over `Option` of a newtype, and the plausible `{ nonce }` shape silently encodes `Some(0)` — measured, and rejected as a thrown `AsPersonError`.

  ```ts
  const eligibility = await readRegistrationEligibility(chain, { registrant });
  if (eligibility.ok && eligibility.value.readyToRegister) {
    const tx = registerPersonhoodTx(chain, { memberKey, proofOfOwnership });
    await submitAndWatch(
      tx,
      withScoreParticipant(accounts.getProductAccountSigner(account))
    );
  }
  ```

  Verified against the flow that ran live on previewnet (spec 1000036, individuality v0.12.1) on 2026-08-28.

- 5613196: **`withLiteAlias` runs a call under a lite-person origin, the way `withAsPerson` runs one under a person origin.**

  Wrap a signer and the `PeopleLiteAuth` transaction extension is filled inside `signTx`, where the nonce and the extension pipeline exist and are still patchable. Three variants: `AliasWithAccount` for calls signed by an account already bound to the lite alias (the free game sign-up leg, `Game.sign_up_with_account_lite_invite`), `AliasWithProof` for the unsigned, ring-VRF-authorized `PeopleLite.set_alias_account` bind leg, and `AliasWithAccountRevised` to refresh a stale binding. Proof messages are computed from the chain's own metadata — blake2-256 of the implication after `PeopleLiteAuth`, or the pallet's `(implication, "revise", account, nonce)` tuple — and never chosen by the caller.

  ```ts
  const signer = withLiteAlias(accounts.getProductAccountSigner(account), {
    tag: "AliasWithAccount",
  });
  await submitAndWatch(
    api.tx.Game.sign_up_with_account_lite_invite({
      account,
      identifier_key,
      airdrops,
    }),
    signer
  );
  ```

  The machinery under `withAsPerson` was already generic over the extension identifier; the slot patching, nonce read-back, proof-request guards and pipeline cache it kept file-private now live in an internal shared module, along with the ordered `signTx` body itself, so both signers run the same steps rather than two copies of them. Encoding is still round-tripped through the metadata of the blob being signed against, which is load-bearing here too: the devnet runtime declares the proof variants without the `RevisionIndex` field the deployed runtimes carry, and that mismatch is a thrown `AsPersonError` rather than a structurally plausible wrong encoding. No behaviour change for `withAsPerson`.

## 0.3.0

### Minor Changes

- d0260a1: **Decode a `PeopleAirdrops` draw event id back to its draw index.**

  `parsePeopleAirdropsEventId(eventId)` is the inverse of `peopleAirdropsEventId`. It returns the `u64` draw index, or `null` for anything that is not a `PeopleAirdrops` id — a `Game` id, a foreign base, a malformed string. `null` rather than a throw because `Airdrop.Events` holds both schedulers, so a caller sweeping it with `getEntries()` meets foreign ids as a matter of course.

  The package could previously only derive ids forward, from indices the caller already held. That holds for the `Game` path, which has a per-game count to enumerate from, but not for `PeopleAirdrops`, whose ids only arrive from that shared map.

- d0260a1: **Expose candidate progress as part of personhood state.**

  `derivePersonhoodState` now reports the consecutive attended games remaining on `Candidate`, accounting for streak-weighted score accrual and absence resets.

  **Breaking for candidate-state producers.** `gamesRemaining` is a required member of the exported `Candidate` variant, so hand-built states and exact fixtures must add it. Callers that only consume the derived state are unaffected.

- d0260a1: **`readCurrentGame` answers "is this player in?", and takes a PAPI client directly.**

  Pass `players` and the running game carries a `registration` read at the same pinned
  block. One person is keyed twice in `Game.Players` — by account and, once recognized,
  by alias — so every key the caller holds goes in and any hit is `Registered`. A key
  read that fails is `Unknown`, never `NotRegistered`, and does not fail the game read;
  leave `players` out and it is `Unchecked`. That path needs the new `GamePlayersChain`
  on top of `GameChain`; the existing call without `players` is unchanged.

  ```ts
  const game = await readCurrentGame(chain, {
    players: [
      { tag: "Account", accountAddress },
      { tag: "Alias", alias },
    ],
  });
  if (game.ok && game.value.tag === "Running") {
    game.value.registration.tag; // Registered | NotRegistered | Unknown | Unchecked
  }
  ```

  `fromPapi(client, api)` builds the chain shape every read here takes from a
  `PolkadotClient` and typed API the caller already holds, for products that resolve
  their own connection instead of using `@parity/product-sdk-chain-client`.

## 0.2.0

### Minor Changes

- f987fd7: **Read a prize draw: derive its event id, then read its state and winner at one pinned block.**

  A prize draw is an `Airdrop` pallet event, and no storage entry lists it. Its 32-byte id is
  derived from a base plus a counter, so the derivation is the entry point to every read here.
  Two pallets schedule draws through the same mechanism and their layouts differ:

  ```ts
  import {
    gameAirdropEventId, // base(27) ++ airdrop_index(u8) ++ game_index(u32 BE)
    peopleAirdropsEventId, // base(24) ++ draw_index(u64 BE)
    readAirdropDraw,
    readGameAirdropEventIds,
  } from "@parity/product-sdk-individuality";

  const chain = await getChainAPI("paseo");
  const ids = await readGameAirdropEventIds(chain, {
    gameIndex,
    airdropsScheduled,
  });
  if (!ids.ok) return;

  const draw = await readAirdropDraw(chain, {
    eventId: ids.value[0],
    registrant: { tag: "Account", accountAddress },
  });
  if (draw.ok && draw.value.outcome.tag === "Won") {
    console.log(draw.value.outcome.ticket, draw.value.phase);
  }
  ```

  `readGameAirdropEventIds` reads `Game.airdrop_event_id_base` from the chain rather than
  assuming it. That is the point of it: `GAME_AIRDROP_EVENT_ID_BASE` is exported for tests and
  offline callers, and a hardcoded copy would go on deriving ids for draws that do not exist if
  the base ever moved, with nothing local to notice. `PeopleAirdrops`' base is _not_ exposed as a
  runtime constant, so that one is hardcoded and guarded by pinned vectors instead — there is
  nothing to read.

  **"Did I win" is a point lookup, not a scan.** `Airdrop.Winners` hashes the registration entry,
  so an identity is all it takes. Pass `registrant` and the outcome comes back as `Won` with the
  ticket, or `NotWon`. Omit it and the outcome is `Unchecked` — a third case on purpose, so "we
  did not ask" cannot be read as "did not win".

  **A draw that is not in storage is a success value, not an error.** It arrives as
  `phase: "Gone"` with `event: null`, which is the steady state for every past draw once the
  lifecycle cleans it up. It is not evidence the draw existed: an id that was never scheduled
  answers identically, and the chain cannot tell the two apart.

  **All reads share one finalized block**, like the personhood read, and the block is reported
  back on the result. A draw's phase and its winner set move together, so reading them a block
  apart can report a draw as still registering while it already holds its winners.

  The eight-variant chain `Status` is collapsed to a six-value `AirdropPhase`
  (`Upcoming`, `Registering`, `Drawing`, `Claiming`, `Settling`, `Gone`) for rendering, with the
  raw variant kept alongside it — the collapse is lossy, and an operator debugging a stalled draw
  needs to know whether it is waiting on randomness or already assigning winners.

  Three chain-data traps the compiler cannot catch, all handled here and all worth knowing if you
  read these entries yourself:

  - **`Status` fields are not uniform across its variants.** `total_participants` is absent in
    `Scheduled` and `Finalizing`, `effective_winners` in `Scheduled` and `Registering`, and
    `claimed` appears only from `Claiming` onwards. These are states a normal draw passes
    through, so `?? 0` is wrong in production, not in a corner case: a `Finalizing` draw did have
    participants, the chain just stopped carrying the figure. They map to `null`.
  - **`winner_cap` is a `Permill`** — parts per million, not a count and not a percentage.
    Exported as `winnerCapPermill` so it cannot be spent as a number of winners.
  - **The prize is a foreign asset.** `prize.assetId` is an XCM location, so formatting
    `assetAmount` with the chain's own `tokenDecimals` is wrong. Read `Assets.Metadata` for that
    id and use its `decimals`.

  `AirdropChain` is typed structurally, like `IndividualityChain`, so a test double satisfies it
  and the package still needs no runtime dependency on `@parity/product-sdk-chain-client`. A
  compile-time assertion in `@parity/product-sdk` checks that a real `getChainAPI` client still
  satisfies it. One thing that assertion cannot cover: PAPI's `SizedHex<N>` erases `N`, so
  `SizedHex<27>` and `SizedHex<32>` are mutually assignable and the base's width is unassertable
  in the type system. It is checked at runtime instead, against a pinned vector.

  **`readDrawRegistration` is new, and separate on purpose.** Before a draw runs, an absent
  `Winners` entry means "not drawn yet" and says nothing about whether you entered.
  `Airdrop.Registrations` is keyed by the 32-byte entropy slot with the registration entry as its
  _value_, so there is no reverse index — and the slot is the schnorrkel-expanded VRF output, which
  not even the player who minted the VRF holds. Answering therefore means scanning every
  registration under the event:

  ```ts
  const registration = await readDrawRegistration(chain, {
    eventId,
    registrant,
  });
  // registration.value.slot         — the slot, which is also the ticket, or null
  // registration.value.entriesScanned — what the scan cost
  ```

  It is its own call rather than a field on `readPrizeStatus` because the cost grows with the
  draw's participant count and nothing bounds it client-side. `entriesScanned` is reported so the
  cost is visible after the fact. Call it when a UI needs "you are in tonight's draw", not on every
  status poll.

  **Registration state is not read here.** "Am I registered, before the draw runs" is a prefix
  scan of every entry under the event: `Airdrop.Registrations` is keyed by the 32-byte entropy
  slot with the registration entry as its _value_, so there is no reverse index — and the slot is
  the schnorrkel-expanded VRF output, which not even the player who minted the VRF holds. The
  scan costs `total_participants` reads, unbounded from the client's side, so it does not belong
  inside a status call a UI polls.

- f987fd7: **Add `withAsPerson`, so a product can send a call that dispatches under a person origin.**

  `withAsPerson(signer, info)` wraps a `PolkadotSigner` and builds the People chain's `AsPerson`
  transaction extension around it. It returns a `PolkadotSigner`, so submission stays with
  `@parity/product-sdk-tx` and nothing there changes: pass the wrapped signer to `submitAndWatch`,
  `batchSubmitAndWatch` or `signSubmitAndWatch` as usual.

  Three variants are typed. `AliasWithAccount` needs no proof and is the everyday case, for an account
  already bound to an alias by `People.set_alias_account`: it reads the nonce from the slot PAPI
  already filled, so the extension's copy and the body's copy cannot disagree. `AliasWithProof` and
  `AliasWithAccountRevised` take a `createProof(message)` callback, which is handed the call
  implication hash. The message is computed here, never chosen by the caller, because it covers the
  nonce, the era, the tip and every other extension after `AsPerson`.

  Two things this handles that a hand-rolled extension does not. It sets `RestrictOrigins` to `true`,
  which PAPI defaults to `false` and which the origin-restriction pallet rejects outright for a person
  origin, before dispatch and with no dispatch error to read. And for `AliasWithProof` it supplies
  `VerifyMultiSignature` as `Disabled`, which is what makes the host assemble an unsigned general
  transaction so the origin is `None`, the only origin that variant accepts.

  Everything is encoded from the runtime metadata the transaction is being signed against, never from
  a hand-written type. The deployed `AsPersonInfo` and the upstream `polkadot-sdk` one both declare a
  variant named `AsPersonalAliasWithProof` with different field lists, so an upstream-derived encoder
  would emit plausible bytes with a field missing.

  The public surface is five names: `withAsPerson`, `AsPersonInfo`, `CreateRingVRFProof`,
  `RingVRFProof` and `AsPersonError`. The metadata-driven pieces underneath stay internal, but they are
  written generically, taking an extension identifier rather than hard-coding `AsPerson`, so the other
  origin-modifying extensions on this chain can reuse them when something needs them.

  Errors arrive as a thrown `AsPersonError`, not on a `Result` channel, because they happen inside
  `PolkadotSigner.signTx`.

  **`AliasWithProof` needs a runtime that paseo has not deployed yet, and the gap is not in the
  encoding.** `People.set_alias_account` requires the proof's context to be one the runtime allows
  accounts to be bound in. Individuality `v0.11.2`, which is what paseo-people-next runs today at
  `specVersion 1000032`, fixes those contexts as constants that no host-minted context can equal, so
  the chain rejects the call however correct the bytes are. Individuality `v0.12.0` derives them with
  the same product-scoped construction the host already uses, so
  `createRingVRFProof(keyHandle, { productId: "peopl.<network>", suffix: Index(0) }, ...)` produces
  exactly the context the call wants. Verified by computing both sides: they are byte-identical.

  So this needs no further SDK work and nothing from the host. When paseo upgrades to `1000035` or
  later, regenerate the descriptors and pass that context; the encoding here is already finished and
  tested against the deployed metadata.

- f987fd7: **Claim a prize: check whether you can, build the call, and confirm afterwards that it landed.**

  ```ts
  import {
    readClaimEligibility,
    claimPrizeTx,
    confirmClaim,
  } from "@parity/product-sdk-individuality";
  import { submitAndWatch } from "@parity/product-sdk-tx";

  const check = await readClaimEligibility(chain, {
    gameIndex,
    airdropIndex,
    registrant: { tag: "Account", accountAddress },
  });
  if (check.ok && check.value.claimable) {
    const tx = claimPrizeTx(chain, { gameIndex, airdropIndex, beneficiary });
    await submitAndWatch(tx, signer, { waitFor: "finalized" });
  }
  ```

  **`Game.claim_airdrop` has five gates and only two are about personhood.** A caller checking
  recognition alone still gets `NotEligibleForAirdrop`, `NotClaiming`, `ClaimingWindowClosed` or
  `NoSuchWinner` back from the chain with nothing local to explain them:

  | Gate                                | On-chain error                 |
  | ----------------------------------- | ------------------------------ |
  | recognized, or reached personhood   | `Game.NotEligibleForAirdrop`   |
  | `last_attended_game == game_index`  | `Game.NotEligibleForAirdrop`   |
  | the draw's status is `Claiming`     | `Airdrop.NotClaiming`          |
  | now is before the draw's `end_time` | `Airdrop.ClaimingWindowClosed` |
  | a `Winners` entry for this identity | `Airdrop.NoSuchWinner`         |

  `ClaimEligibility.blockers` carries **every** cause rather than the first found — a UI that says
  "not recognized" while the window has also closed sends the player to fix the wrong thing.
  `deriveClaimEligibility` is the pure form, for a caller that already holds a draw and a
  participant.

  **The binding deadline is not a timestamp.** Attending the next game overwrites
  `last_attended_game` and closes the claim, usually well before the draw's `end_time`. So
  `ClaimWindow` reports `closesOnNextAttendance` alongside `endTime`, because a countdown alone
  misleads. The runtime's own comment contemplates relaxing `==` to `>=`, which would make that
  `false` — the comparison is in one place for that reason.

  **Resuming after a reload needs no subscription.** A successful claim _removes_ the `Winners`
  row, so `confirmClaim` re-reads it: a ticket still present means the claim has not landed, and
  its absence means it has. That survives a reload, a dropped socket and a closed tab.

  The one caveat is honest in the type: if the draw has also left `Claiming`, the row could have
  been swept by the lifecycle instead, so the answer is `Unknown` rather than `Claimed`. Persist
  the ticket when you claim — it is the only local evidence separating "claimed" from "never won".

  **Submission stays with `@parity/product-sdk-tx`.** `claimPrizeTx` returns the unsigned PAPI
  transaction, so retries, batching and fee estimation work without this package knowing about
  them — the same split `withAsPerson` uses. For a person origin rather than a signed account, wrap
  the signer with `withAsPerson`; the call is identical, because `claim_airdrop` accepts both and
  derives the registration entry from whichever it got. The claim is `Pays::No`, so only a rejected
  one costs a fee.

  Two things worth knowing if you read these entries yourself. `Score.Participants` keys the alias
  variant `Person` where `Airdrop`'s registration entry calls it `Alias` — same identity, two
  spellings, and the wrong one reads nothing and looks like a missing record. And
  `readClaimEligibility` takes `now` in Unix **seconds**, defaulting to the device clock; pass the
  chain's own time if you have it, since a clock minutes fast will call a live window closed.

  **Also corrected:** `AirdropOutcome.NotWon` was documented as meaning "not drawn yet" or "did not
  win". It has a third meaning — **won and already claimed**, since claiming removes the row. The
  doc now says so.

- f987fd7: **Read the current game: its phase, the deadline that phase runs to, and what is scheduled next.**

  ```ts
  import { readCurrentGame } from "@parity/product-sdk-individuality";

  const chain = await getChainAPI("paseo");
  const result = await readCurrentGame(chain);
  if (!result.ok) return;

  if (result.value.tag === "Running") {
    const { index, phase, nextDeadline, airdropsScheduled } = result.value.game;
  } else {
    // No game right now — the chain's normal state between games.
    const next = result.value.upcoming[0];
  }
  ```

  **No game running is a success value, not an error.** One game exists at a time and each is
  killed when it ends, so `BetweenGames` is the state the chain is in most of the time. It carries
  `lastGameIndex` — the counter only moves when a game is _created_, so it still names the game
  that just ended, which is the index a prize from that game is claimed against. It is `null`
  before any game has ever existed, because games are numbered from 1.

  **The phase comes from the chain's `GameState`, never from comparing timestamps to a clock.**
  Transitions run in an offchain worker's own time, so a boundary can be in the past while its
  phase is still current. `nextDeadline` is selected from the stored boundary matching the phase,
  and is `null` for `PlayerProcess` and `Cancelling`, which end when their work finishes rather
  than at a time.

  **Stored boundaries and derived ones are kept apart on purpose.** A running game carries the
  boundaries it was created with, and `CurrentGame` reports those and never re-derives them —
  governance can change `Game.StoredPhaseDurations` afterwards, at which point a re-derivation
  would contradict the chain's own stored values. An upcoming schedule stores only its play time,
  so its boundaries have nowhere to come from _but_ derivation: `GameSchedulePreview.timeline`
  mirrors the runtime's `GameTimes` trait, saturating arithmetic included, and is documented as a
  projection that moves if the durations do. `gameTimeline` is exported for callers doing their
  own reads.

  Also exported: `readCurrentGame` reports the `durations` its projections were built with, so a
  caller can tell which source they came from — `Game.StoredPhaseDurations` when governance has
  set an override, and the `Game.DefaultPhaseDurations` constant otherwise. The constant is read
  only in the fallback case, which keeps the one un-block-pinned value in this read out of the
  common path. PAPI serves constants from the client's current runtime rather than from a block,
  so it can only disagree with the pinned block across a runtime upgrade landing mid-read.

  Two counts that look interchangeable and are not. `CurrentGame.airdropsScheduled` is how many
  draws the game _actually_ got — scheduling stops at the first failure — and is the count event
  ids may be derived from. `GameSchedulePreview.airdrops` is what a schedule _asks_ for, useful
  for showing a prize before the game exists and wrong for deriving ids.

  **The game surface is paseo-only for now, and the descriptors say so.** The committed devnet
  metadata predates the multi-airdrop game work: its `GameSchedule` carries a single optional
  `airdrop_prize` rather than a list of draws, its `GameInfo` has no `airdrops_scheduled`, its
  `PhaseDurationValues` still carries the `airdrop_claim_window` that moved onto each draw, and
  its `Game.airdrop_event_id_base` is 28 bytes to paseo's 27 — a different event-id layout
  altogether. A devnet client therefore fails `GameChain` structurally, and the compile-time
  contract in `@parity/product-sdk` asserts that failure deliberately, so a re-pinned devnet
  breaks the assertion instead of leaving the read quietly unsupported.

  That last divergence is worth knowing if you derive event ids yourself: nothing in the type
  system catches it, because PAPI's `SizedHex<N>` erases `N` and a 28-byte base satisfies every
  signature a 27-byte one does. The length check in `gameAirdropEventId` is the whole guard, which
  is why it throws rather than padding or truncating.

- f987fd7: **Sign up for the game, and enter its prize draws in the same call.**

  ```ts
  import {
    readGameSignUpRequirement,
    mintAccountAirdropVrfs,
    signUpWithAccountTx,
  } from "@parity/product-sdk-individuality";
  import { submitAndWatch } from "@parity/product-sdk-tx";

  // `accounts.signVrf` takes the account first and returns a Result, so it needs an
  // adapter. `txSigner` is the ordinary PolkadotSigner, not the same object.
  const vrfSigner = {
    signVrf: (label, items) =>
      accounts.signVrf(account, label, items).match(
        (sig) => sig,
        (cause) => {
          throw cause;
        }
      ),
  };

  const req = await readGameSignUpRequirement(chain, {
    registrant: { tag: "Account", accountAddress },
    keyType: "sr25519",
  });
  if (!req.ok || !req.value.canSignUp) return;

  let airdrops;
  if (req.value.canEnterDraws) {
    const vrfs = await mintAccountAirdropVrfs(vrfSigner, {
      eventIds: req.value.eventIds,
      publicKey: account.publicKey,
    });
    if (!vrfs.ok) return;
    airdrops = vrfs.value;
  }

  const tx = signUpWithAccountTx(chain, {
    identifierKey,
    airdrops,
    airdropsScheduled: req.value.airdropsScheduled,
  });
  await submitAndWatch(tx, txSigner, { waitFor: "finalized" });
  ```

  **Registering for the game and entering its prize draws are one extrinsic.**
  `sign_up_with_account` takes `airdrops: Option<AirdropVrfs>` holding exactly one VRF per
  scheduled draw, in airdrop-index order. Pass nothing to sign up without entering any draw.

  **The `AirdropVrfs` variant is not the caller's choice** — the chain picks it from the player's
  `Score` recognition and rejects the other one with
  `Game.InvalidAirdropVrfVariantForRecognition`:

  | `recognition.is_recognized()`                 | Required variant                     | Buildable |
  | --------------------------------------------- | ------------------------------------ | --------- |
  | `false` — `NotRecognized`, `Suspended`        | `Account` — sr25519 VRFs             | yes       |
  | `true` — `Recognized`, `ExternallyRecognized` | `Alias` — ring-VRF membership proofs | **no**    |

  `Suspended` is _not_ recognized, so a suspended player stays on the account path — the check is
  `is_recognized()`, not "anything but `NotRecognized`".

  **Recognition is only half the gate.** The account arm also destructures the origin, so a
  **person** who is not recognized satisfies neither arm: the account variant wants an account
  origin, the alias variant wants recognition. Such a player can sign up but can enter no draw,
  which is the `AccountVrfsNeedAnAccount` blocker. Worth knowing because a rejected sign-up costs a
  fee, `Pays::No` applies on success only, and the airdrop registration rides inside the same
  extrinsic, so a refused draw entry loses the game sign-up with it.

  **A recognized player cannot enter the draws through any SDK or host available today.** The
  `Alias` variant needs a ring-VRF proof at the context
  `blake2_256("pop:polkadot.network/airdrop" ++ event_id)`, and every context a host will sign
  under is `blake2b_256("product/" ++ productId ++ "/" ++ suffix)`, computed by the host itself
  from a `ProductProofContext` that admits nothing else. The two preimages cannot be made to
  agree, so this needs a chain or host change rather than more SDK code. It surfaces as the
  `AliasVrfsUnavailable` blocker, and it is why `signUpWithAccountTx` offers no `Alias` argument:
  an argument that always fails on chain is worse than no argument. **Such a player can still sign
  up** — with no draw entry — which is the whole difference the blocker makes.

  **Gate the sign-up on `canSignUp`, and only the draw entry on `canEnterDraws`.** A recognized
  player has `canSignUp: true` and `canEnterDraws: false`, so gating both drops them silently.

  **Read the requirement first; it is not optional.** Event ids are derived from the game index
  _and_ the draw count, which must come from the same block, and the entry count must equal
  `airdrops_scheduled` exactly. A count mismatch fails the whole sign-up, deposit included, and
  ids derived from a stale index address draws that do not exist.
  `GameSignUpRequirement.blockers` reports every cause rather than the first, and separates the
  ones that stop the extrinsic (`NoGameRunning`, `NotInRegistration`, `RegistrationEnded`,
  `AlreadyRegistered`) from the ones that stop only the draws (`AliasVrfsUnavailable`,
  `AccountVrfsNeedAnAccount`, `NoDrawsScheduled`, `NotSr25519`). Each tag names a condition that
  holds on its own: a game that scheduled no draws reports `NoDrawsScheduled`, not a variant the
  player could not have supplied anyway.

  **Only sr25519 accounts can take the account path**, because the pallet reinterprets the account
  id _as_ the sr25519 public key. Nothing on chain records which scheme a 32-byte account id
  belongs to, so this cannot be read — pass `keyType` (`"sr25519" | "ed25519" | "ecdsa"`) and get a
  `NotSr25519` blocker, or omit it and own the check. For the same reason the transcript's `signer` item must be the account that
  signs the sign-up, not any other key the player holds.

  `airdropVrfTranscript`, `airdropVrfDomain` and `AIRDROP_VRF_TRANSCRIPT_LABEL` are exported for a
  caller minting VRFs some other way. Both the transcript
  label and its domain prefix are module-level `pub const`s in the airdrop pallet, so unlike
  `Game`'s event-id base neither reaches metadata; the pinned test vectors are the only guard, the
  same situation the `PeopleAirdrops` event-id base is in.

  **There is no local VRF verification step.** dim2-spa verifies before submitting, because one
  bad entry fails the whole sign-up — but schnorrkel VRF verification has no implementation in
  this workspace, and the failure it guards against is the wrong signing key, which the transcript
  binds and this code checks without any crypto. VRFs are minted sequentially rather than in
  parallel: each is a signing operation, and firing sixteen at once is hidden by an `AutoSigning`
  allowance right up until a product ships without one.

  **Paseo only.** Devnet's pinned metadata predates the multi-airdrop sign-up: its call takes
  `airdrop`, singular, so `airdrops` would encode as `undefined` and enter no draw, silently. The
  umbrella contract test asserts a devnet client fails `GameChain & SignUpChain`. `SignUpChain`
  alone cannot reject devnet, since a `tx` argument is checked against a supertype and
  excess-property checking does not apply between named types; `GameChain` is the half that rejects
  it, by needing `airdrops_scheduled`.

- f987fd7: **`readPersonhoodState` now takes an account as well as a username, and every resolved answer carries the numbers behind it.**

  Two additions, both purely additive: no existing field changed and no state variant moved.

  `readPersonhoodState(chain, { account })` reads an account's standing directly. It _skips_ the `Resources.UsernameOwnerOf` lookup rather than adding a read, so the account path costs one round trip less than the username path — which is the common case for a profile or results screen, where an account is already in hand and the name is not. `UsernameUnowned` is unreachable on this path: nothing was looked up, so an account with no records resolves to `NotEnrolled`. Exactly one of `username` or `account` is accepted, checked at runtime: both, or neither, is an `err` result and costs no round trip. The option type rejects the obvious literal but not `{ username: maybeName, account: maybeAccount }` where both are `string | undefined`, so the runtime check is what holds the rule.

  Every `Resolved` result now carries `metrics`: `score`, `personhoodThreshold`, `misses`, `allowedMisses` and `window`, from the same pinned snapshot as the state and at no extra read. The state variants only carry payload where the derivation needs it — `Candidate` has a score, `Member` does not — so a UI rendering progress for everyone previously could not read a score off half the union. It can now, without switching on the tag.

  **`metrics.misses` is not `Caution.misses`.** The metric is what the window holds _now_. `Caution.misses` is a projection: what it would hold after one more absence, which is what the grace policy is evaluated against. A screen showing "you have missed 2 of the last 8 games" wants the metric.

  Two items from the same issue are deliberately not here. The `NotMember` host probe stays out of this read: it can only answer for the local user's own registered key, it needs a prior key registration that writes host-local state, and its `KeyNotRegistered` error — the fresh-install case — says nothing about personhood. `People.AccountToPersonalId` stays unread, because the specification behind this state machine says no PersonalId reaches the client, and the host's own identity model does not carry one either.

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

- f987fd7: **Read a game's prize draws and whether you won any of them, all at one block.**

  ```ts
  import { readPrizeStatus } from "@parity/product-sdk-individuality";

  const status = await readPrizeStatus(chain, {
    registrant: { tag: "Account", accountAddress },
  });
  if (status.ok && status.value.tag === "Draws") {
    for (const draw of status.value.draws) {
      if (draw.outcome.tag === "Won") console.log(draw.eventId, draw.phase);
    }
  }
  ```

  **This exists as one function because the composition is the hard part.** `readCurrentGame` and
  `readAirdropDraw` each pin their own finalized block when called alone, so assembling this by
  hand reads two blocks and can report a draw as still registering while it already holds its
  winners. `readPrizeStatus` pins once and hands the snapshot to every inner read.

  **Claiming after the game ends is the ordinary case, and it needs a count only you have.**
  `airdrops_scheduled` lives on `Game.Game`, which holds the _running_ game — but a claim window
  runs to the draw's `end_time`, by which point the chain has moved on and the ended game's draw
  count is unreadable. So pass what you captured while it ran:

  ```ts
  await readPrizeStatus(chain, {
    game: { index: 41, airdropsScheduled: 2 },
    registrant,
  });
  ```

  Supplying `game` skips the game read entirely — four fewer storage reads — so `game` on the
  result is `null` even if that index happens to be the running one. The result reports
  `drawCountFrom: "chain" | "caller"` so a consumer knows which it got.

  **There is no probe fallback, deliberately.** Probing event ids upward cannot distinguish a draw
  that was cleaned up from one that was never scheduled, so a short answer would read as "you won
  nothing" — the one wrong answer that matters here. Between games with no captured game, the
  result is `NoGame` carrying the upcoming schedule, rather than a guess.

  `readPrizeStatus` deliberately does not scan `Airdrop.Registrations`; `readDrawRegistration`
  does, and ships in the same wave.

  Internally, block pinning moved into one place so the inner reads can share a snapshot. No public
  API changed for that, and `readCurrentGame` / `readAirdropDraw` still pin their own block when
  called directly.

- f987fd7: **Fixes from review of the game and prize surface.**

  Two correctness fixes, both changing behaviour a caller can see.

  `readDrawRegistration` compared SS58 address strings, so the same account encoded under a
  different network prefix did not match and a player who was entered in a draw read as not
  entered. It now compares decoded public keys. Aliases keep the case-insensitive compare, since a
  32-byte alias really is hex. `addressesEqual` in `@parity/product-sdk-address` had the
  same limitation and is fixed the same way, so it now returns true for one account written
  under two prefixes and still returns false, rather than throwing, for a malformed input.

  `@parity/product-sdk-address` takes a `minor` rather than a `patch` for two reasons the repo's
  convention names: `publicKeysEqual` is new public surface, and the `addressesEqual` change is
  breaking under pre-1.0 semver, since a comparison that returned false now returns true.

  **Behaviour change worth reading if you use `addressesEqual`.** It now compares the account, not
  the encoding, so two SS58 strings for one key are equal even when their network prefixes differ.
  Anything that relied on the old string compare to tell networks apart needs the prefix from
  `ss58Decode` instead. The doc comment above the function said the opposite until now, which is
  fixed too.

  The correctness comes at a cost: a non-matching pair is decoded, roughly 20 microseconds, where an
  exact match still short-circuits for nothing. That is fine per call and adds up in a loop, so
  `publicKeysEqual` is now exported for that case. Decode the address you are searching for once
  with `ss58Decode`, then compare keys against each candidate.

  `confirmClaim` mapped every non-claiming draw to one of two phases, so a draw still assigning
  winners was reported as though the lifecycle had swept the winner row, which reads as "the window
  is over". It now reports the draw's real phase, and an unrecognised status variant fails on the
  error channel instead of being reported as some existing phase, matching every other decode here.

  **`claim_airdrop` has six gates, not five.** The prize asset must still be enabled for airdrops,
  and the check was missing. That matters because `Pays::No` applies only on success, so a claim
  this library green-lit and the chain refused cost the caller a fee. `readClaimEligibility` now
  reads `Airdrop.SupportedAssets` and reports a `PrizeAssetDisabled` blocker.

  **Breaking, before anything shipped:** `ClaimBlocker`'s `AttendedALaterGame` is now
  `DidNotAttendThisGame`. The chain tests `last_attended_game == game_index`, so the blocker also
  fires for a player who attended an earlier game or none at all, and the old name made a product
  render "you played again" to someone who never played. Compare `lastAttendedGame` to the game
  index to tell the three cases apart. `ClaimInputs` also gains a required `prizeAssetEnabled`.

  `claimPrizeTx` returned `unknown`, so the usage in its own documentation did not typecheck when
  passed to `submitAndWatch`. `ClaimChain` is now generic in the transaction type and the type is
  inferred from the chain, so the documented call compiles with no type argument and no cast.

  `readPrizeStatus`'s `NoGame` result now carries `lastGameIndex`, the game that just ended. That is
  the index a late claim is keyed by, and it was being discarded even though the underlying read
  returned it, forcing a second call on a second block.

  `ClaimEligibility.window` now documents what it does: the draw's deadlines whenever the draw
  exists, independent of whether this caller can claim. Read `claimable` for that.

  `readClaimEligibility` no longer reports `PrizeAssetDisabled` for a draw whose event row is gone.
  There is no asset id to look up there, so the gate is not applicable rather than failed, and
  `DrawNotClaiming` already explains the situation. `ClaimInputs.prizeAssetEnabled` is
  `boolean | null` for that reason.

  The registration scan builds its comparison once instead of per entry, which halved the time on a
  10,000-entry draw in a local measurement. It also makes a malformed account address fail the same
  way every time, where before it threw only if the draw happened to contain an account entry and
  answered "not registered" otherwise.

  The `product-sdk-individuality` skill now documents the game, the draws and the claim, including
  the six gates, the fee on a refused claim, and why the claim deadline is not a timestamp.

## 0.1.0

### Minor Changes

- 3655724: **New package `@parity/product-sdk-individuality`: read a person's personhood state from the individuality chain (#287).**

  `readPersonhoodState(chain, { username })` answers one question — for a DotNS username, what
  is that person's standing on the individuality chain? — and answers it from **one pinned
  finalized block**. It returns a `Result<PersonhoodResult, ProductIndividualityError>`, per the
  SDK-wide error model, so nothing throws. Two of the six underlying values (`Score.PersonhoodThreshold` and
  `Score.AbsenceGraceRatio`) are session-updated with schedules behind them, so an unpinned
  batch can mix eras and still look valid. The block used is reported back on every result.

  The answer is a closed union of seven states, discriminated by `tag`:

  | `tag`             | Payload                                                 |
  | ----------------- | ------------------------------------------------------- |
  | `NotEnrolled`     | —                                                       |
  | `Lite`            | —                                                       |
  | `Candidate`       | `score`, `personhoodThreshold`                          |
  | `MembershipReady` | —                                                       |
  | `Member`          | `activeWeeks`, `lastAttendedGame`                       |
  | `Caution`         | `misses`, `allowedMisses`, `window`, `lastAttendedGame` |
  | `Suspended`       | —                                                       |

  wrapped by `UsernameUnowned | Resolved`, both carrying `{ blockHash, blockNumber }`.

  **`UsernameUnowned` is a success value, not an error.** The chain was asked and answered
  that nobody owns that username, so it arrives as `ok({ tag: "UsernameUnowned", ... })`.

  **Everything that can fail arrives on the `err` channel**, typed as
  `ProductIndividualityError` and recognised by `isSdkError`. Two kinds reach it:
  `IndividualityDecodeError` when the chain returns a shape the descriptor says is impossible,
  and the base error carrying anything else as its `cause` — an unreachable node, an aborted
  signal, or the pinned block leaving the follower's window mid-read. Error messages are fixed
  strings and never interpolate chain data.

  The grace-policy decode enforces the runtime's own invariants (`window <= 8` and
  `allowedMisses < window`), so a byte order that was ever wrong fails loudly rather than
  silently making `Caution` unreachable for every member.

  **Not an authorization oracle.** This is a client-side read in a client-side library, and a
  backend that trusts "the SDK said `Member`" is trivially spoofed. Anything gating value must
  verify on chain itself. Stated again in the module doc and the package skill.

  **The derivation is exported separately from the read.** `derivePersonhoodState(snapshot)` is
  pure — no chain client, no host container — so callers doing their own reads, and the
  eligibility half tracked in #291, can consume the state machine on its own. Also exported:
  `decodeAbsenceGracePolicy` and `toPersonhoodParticipant` for turning raw
  `Score.Participants` and `Score.AbsenceGraceRatio` values into domain shapes.

  **Chain resolution stays with the caller.** The package accepts an already-connected client
  rather than resolving an environment itself, so which individuality chain is read is the
  caller's choice:

  ```ts
  const chain = await getChainAPI("paseo");
  const result = await readPersonhoodState(chain, { username: "alice.dot" });
  ```

  The parameter is typed structurally — anything exposing the storage entries satisfies it,
  including a test double — matching how `getBalance` and `resolvePeopleUsernameOwner` already
  type their chain arguments. A compile-time assertion in `@parity/product-sdk` checks that a
  real `getChainAPI` client still satisfies it, so a descriptor regeneration that changes an
  entry fails the typecheck. That also means no runtime dependency on
  `@parity/product-sdk-chain-client`: this package depends only on
  `@parity/product-sdk-errors`, `@parity/result` and `polkadot-api`.

  The alias is read from both `People.AccountToAlias` and `PeopleLite.AccountToAlias`,
  preferring the former. Both pallets carry the entry with the same shape, and a Lite person's
  alias lives in the second, so consulting only `People` would leave their alias-keyed
  participant record invisible and report them as `Lite`.

  Two traps worth knowing if you read these entries yourself, both invisible to the compiler
  and both verified against the committed metadata: `Score.PersonhoodThreshold` is a `u8`
  (PAPI types `u8` and `u32` alike as `number`), and `Score.AbsenceGraceRatio`'s byte order is
  `(allowed_misses, window)` — the metadata tuple is anonymous, so the order comes from the
  pallet's doc comment rather than the type. Use `decodeAbsenceGracePolicy` rather than parsing
  the hex yourself.

  Reading `game` or `airdrop` state, the eligibility derivation, and transaction construction
  are all out of scope here — see #291 and #290.

  Re-exported from the umbrella as `@parity/product-sdk/individuality`. Documented by the
  `product-sdk-individuality` skill.
