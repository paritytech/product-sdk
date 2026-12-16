# @parity/product-sdk-nfts

## 0.5.1

### Patch Changes

- 9a82d4a: **Network values now come from each network's signed Trinity stack, Polkadot is served, and Kusama is gone.**

  - `@parity/product-sdk-descriptors` ships the signed stack copies of `polkadot`, `paseo-next-v2`, `previewnet` and `pcf-devnet`, verified at build. `./stacks` exports `ENVIRONMENTS`, the `Environment` type, `environmentOfGenesis`, and per environment `STACK_NAMES`, `STACK_GENESIS`, `STACK_BULLETIN_RPCS`, `STACK_TLDS` and `STACK_DOTNS`; `./stacks/signed` exports the signed copies as `trinity-stack generate` writes them. `@parity/product-sdk-host`, `@parity/product-sdk-terminal`, `@parity/product-sdk-individuality` and `@parity/product-sdk` now depend on `@parity/product-sdk-descriptors` directly and read these values from it at run time, so a descriptors release updates them. Host, terminal and individuality therefore now install `@parity/product-sdk-descriptors` (about 5.7 MB download), while their bundles import only its small `./stacks` module. The build fails when a chain's pinned genesis differs from its stack's. It adds `./polkadot-bulletin` and `./polkadot-individuality`, re-pins the previewnet chains after previewnet restarted from genesis, and removes `./kusama-asset-hub`.
  - `getChainAPI("polkadot")` now connects, typed from Polkadot's own descriptors; reads that need a pallet Polkadot People does not run (`Game`, `Score`, `Airdrop`, `PeopleAirdrops`, `ProofOfInk`) no longer compile against it. **Breaking:** `getChainAPI()` without an argument is now typed as any environment's client (`AnyPresetClient`), so a read only some networks run (e.g. `Game`) needs `getChainAPI("paseo")` or another explicit network. **Breaking:** `"kusama"` is no longer an `Environment`.
  - `BULLETIN_RPCS` lists every Bulletin endpoint of each stack, `polkadot` included, in the stack's order, so `BULLETIN_RPCS.devnet[0]` is now `wss://bullet.sik.rocks`. **Breaking:** it is typed `Readonly<Record<Environment, readonly string[]>>`, so an indexed endpoint is `string | undefined` under `noUncheckedIndexedAccess`, and `BULLETIN_RPCS.kusama` is removed.
  - `CloudStorageNetworks` gains `polkadot`, and its genesis hashes come from the stacks.
  - `DOTNS_ADDRESSES` is now keyed by network (`polkadot`, `paseo`, `previewnet`, `devnet`). The default `"pinned"` address source uses the set of the network whose Asset Hub genesis the runtime reports through `System.BlockHash(0)`, and fails with the new `UnknownNetwork` reason on any other chain unless every address is passed. **Breaking:** code reading `DOTNS_ADDRESSES.registry` now reads `DOTNS_ADDRESSES.<network>.registry`, and the addresses are lowercase rather than EIP-55 checksummed.
  - **Breaking:** `TerminalNetwork` is now `{ stack }`: the `people`, `bulletin` and `assetHub` fields and `TerminalChain` are removed, and the terminal reads its chains and endpoints from the stack's descriptor. `TerminalNetworks` offers `paseo-next-v2`, `previewnet`, `pcf-devnet` and `polkadot`. The `network` option of the terminal and of `createAuthClient`, typed `TerminalNetworkOption`, also accepts a stack's `polkadotapp://stack` link, its `https://` descriptor URL or a `.json` descriptor file, and any other string fails listing the known names; the core runs only signed stacks, so a URL or file must be signed by a known stack. The terminal now depends on `@parity/trinity-stack`, and the terminal and auth now need Node 22.3 or later. A built-in name now fetches its stack's link at start, like a link does, and runs the shipped copy when the source is unreachable or serves nothing newer. **Breaking:** the default storage folder is now one per stack, `~/.polkadot-apps/<appId>/<stack>` (the known stack's name, or `stack-` and a hash of the stack id, as truapi-host-cli uses), and `defaultStorageDir(appId, network)` takes the network; a session in `~/.polkadot-apps/<appId>/core` moves into the `paseo-next-v2` folder on first start, so paseo-next-v2 users stay paired. An explicit `storageDir` is shared by every stack. `prepareDefaultStorageDir` and `resolveNetwork` are exported. `createAuthClient` resolves its network once per client and uses that stack's folder under `~/.polkadot-apps/<dappId>`.
  - `@parity/product-sdk-errors` exports `parseChainEntryError` and its `ChainEntryFailure` result. Individuality reads report a runtime entry the chain or its descriptors lack as `IndividualityChainEntryError`, carrying the entry, the SDK environment (`network`) and the chain spec name (`chainName`), typed `PeopleChainIdentity`; the message is now the SDK's own, with polkadot-api's error on `cause`. A constant read of a pallet the runtime lacks is reported the same way, with polkadot-api's `TypeError` on `cause.cause`. **Breaking for implementors:** a hand-built chain passed to `watchPlayer` must now also have `individuality.query.Game.Players`. NFT reads now recognise runtime API and call entries as well as storage, and the message for a missing one no longer blames a specific pallet.
  - `createFakeContractRuntime` from `@parity/product-sdk-contracts/testing` takes a `genesisHash` option, returned by `api.query.System.BlockHash.getValue(0)`, so a test can run the pinned dotNS address source against the fake.

- Updated dependencies [9a82d4a]
  - @parity/product-sdk-errors@0.3.0

## 0.5.0

### Minor Changes

- 73fbe82: `getClaims` no longer reports a minted credit as `earned` once its tree is finished. The People chain drops a tree's root when the claims chain has finished with it, every leaf spent or past its deadline, and keeps the awards a while longer; until now the awards of such a block came back as credits `earned` again, with no time and no proof, and a wallet showed a minted credit as one still to mint. A rootless award block below the pinned People block is now read against the Asset Hub `ClaimedLeaves` bitmap: a spent leaf is `claimed`, with its leaf index, and the rest of the block is one `unprovable` entry, as a pruned block is. Such a `claimed` entry has `awardedAt: null` and `gameIndex: null`, because the award record holds only the claimant and the credit. A null time no longer means a block still to be rooted; use `state === "earned"` for that. Asset Hub's expiry sweep removes the bitmap with the tree, so from then on a minted credit reads `unprovable` and no longer `claimed`. `getClaims` now pins the People block first and the Asset Hub block after it. A root is deleted on People only after the last claim on Asset Hub, so the Asset Hub block then has that claim.

## 0.4.1

### Patch Changes

- f508532: `getApprovedCollections("previewnet")` lists the demo collections on Previewnet Asset Hub: Coffee and Tea, Jobs and Sports. Previewnet answered an empty list before.

## 0.4.0

### Minor Changes

- 45dc779: Add `getApprovedCollections(network)`, the collections apps offer for claims on a network, as plain ids. Any owner can register a collection for claims, so which ones to offer players is a product decision, now kept in one place instead of in each app.

## 0.3.0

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

- @parity/product-sdk-utils@0.2.1

## 0.2.0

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

- 133451f: `getInstanceDisplays(chain, instances)` reads the display metadata of minted
  NFTs by instance id: `name`, `collectionName`, `rarity`, `imageRef`, the full
  three-layer `attributes` bag, the (collection, item) each instance was minted
  from as the runtime resolves it, and `transferability`, `supply` and
  `liveSupply` from its item definition.

  `name` is the instance's own — its instance layer, else its item layer — and
  does **not** inherit the collection's, which is reported beside it as
  `collectionName`. Inheriting is right for `image` and `rarity`, where the
  collection sets a default for its items, and wrong for `name`, where the
  collection layer holds the name of a different thing. A deployment that names
  its collection and titles items by `archetype` would otherwise see every item
  wearing the collection's name. This differs from `CollectionItem.name`, which
  merges the two; that read shipped first and this is the shape both should
  have. Positional like `previewClaim`, with a per-instance `Found` /
  `NotFound` tag — an unminted or burned instance is a clean miss on the `ok`
  channel, and an instance with no metadata at all (every claim-minted one
  today) is still `Found`. `getInstanceDisplay` is the same read for one id.

  The read takes its own chain contract, `NftsInstancesChain`: the runtime API
  `api.ScarcityApi.metadata_batch` and `query.Scarcity.ItemDefs`, both of which
  a pruned descriptor whitelist must carry, plus the raw client. A `getChainAPI`
  client satisfies it whole.

  The read is capped at `MAX_INSTANCES_PER_READ` (128) instances per call and
  refuses above it rather than paging: every other read here walks a space the
  chain sizes, while this one answers a list the caller already holds, so a
  cursor would page someone over their own input. The cap is the package's
  contract rather than a reading of the chain, though it coincides with the live
  runtime's `metadata_batch` cap, so a full read is one runtime call there and a
  deployment configured lower reports its own cap for the read to re-chunk to.
  The definitions are then one keyed read over the deduplicated
  `(collection, item)` pairs, so they cost one serial hop and nothing per
  instance. The three definition-backed fields are `null` together, and only
  when the definition is gone from under a live instance.

  `NftsIdError` now also reports out-of-range `u64` instance ids; its `id` field
  widened from `number` to `number | bigint`. The constructor shape is unchanged
  (`(id, options?)`): which space the id missed follows from the value's type.

  `getCollectionItems` now refuses an item definition carrying a transferability
  variant this package does not know with an `NftsDecodeError`, instead of
  passing the unknown string through a field typed as the `Transferability`
  union. It is the same refusal `getInstanceDisplays` makes, through the one
  shared decoder. This is a behavior change for consumers: the two variants the
  runtime has today still read as before, but a future third variant now fails
  the read on the `err` channel where it previously reached callers as an
  untyped string, so a consumer wanting to tolerate an unknown variant must
  handle the `NftsDecodeError`.

## 0.1.0

### Minor Changes

- 41d7ee8: **`getVerifiedArtwork(imageRef, { source })`: the bytes an image reference names, only when they hash to it.**

  An `ImageRef` is a content address, an ASCII CID or a bare 32-byte digest, and neither is the
  bytes. Wherever the bytes come from, they are only the artwork if they hash to the digest the chain
  committed to. This read decodes the reference into an address, asks a caller-supplied source for the
  bytes, hashes them the way the multihash says, blake2b-256 or sha2-256, and answers `Verified` with
  the bytes only when the digests match.

  ```ts
  const art = await getVerifiedArtwork(item.imageRef, {
    source: preimageSource(manager),
  });
  // -> ok({ tag: "Verified", address: { cid, digest, multihash }, bytes })
  //    ok({ tag: "Missing", address })      the source had nothing
  //    ok({ tag: "Mismatch", address })     the source lied, and the bytes are withheld
  //    ok({ tag: "Unreadable" })            no address, or a multihash it cannot check
  ```

  Two sources ship. `preimageSource(manager)` reads the host preimage manager by digest, which on
  Bulletin is the preimage key, so no CID round trip is needed. `gatewaySource(baseUrl)` reads an IPFS
  gateway by CID. Both are typed structurally, so this package depends on neither the host package nor
  a fetch implementation, and a test or a cache can stand in for either.

  `artworkAddress(imageRef)` is exported on its own for a caller that only wants the CID, for example
  to build a gateway URL for an `<img>` it is willing to trust.

- 41d7ee8: **`getClaims(chain, { claimant })`: every NFT claim credit one claimant holds, with where each stands.**

  A credit is awarded on the People chain and spent on Asset Hub, so this is the first read here that
  spans two chains. It takes `NftsChain & NftsCreditsChain`, the new contract for the People side plus
  the two `NftClaims` entries on Asset Hub, and a client from `getChainAPI(...)` satisfies both at
  once. Two blocks are pinned, one per chain, and both come back in `at`.

  ```ts
  const result = await getClaims(chain, {
    claimant: { tag: "Account", address },
  });
  // -> { at: { individuality, assetHub }, claims: [{ hash, awardBlock, awardedAt, gameIndex, leafIndex, proof, state }] }
  ```

  `state` is one of four. `earned` means the award block has no root on Asset Hub yet, so a claim
  would be refused. `claimable` means the root arrived and the leaf is unspent. `claimed` means the
  leaf is spent, and a claim made before Asset Hub swept the tree still reads as claimed after it.
  `unprovable` means the awards of the block are gone, pruned or expired, so the block counted but its
  credit count and hashes went with the awards. That case is one entry per block with `hash: null`,
  reported rather than dropped, because a shelf that silently loses old credits is worse than one that
  says why. An `earned` entry with `hash: null` is a block still to come. Proof errors that are
  integrity failures, `RootMismatch`, `LeafCountMismatch` and `LeafIndexOutOfBounds`, land on the `err`
  channel.

  Each claim carries the Merkle `proof` a mint spends, the sibling hashes from its leaf up to the
  root, so a later mint needs no second read. It is `null` for a block with no root yet and for an
  unprovable one.

  A claimant is `{ tag: "Account", address }` or `{ tag: "Person", alias }`. The pallet keys the two
  apart and nothing links them, so a player who moved from account to alias has to be read twice.

  Six new descriptor entries for apps that prune their own: `NftCredits.NftClaimCreditBlocks`,
  `NftCredits.NftClaimCreditAwards`, the runtime APIs `NftCreditsApi.nft_claim_credit_roots` and
  `nft_claim_credit_proofs` on the People chain, and `NftClaims.CreditTrees` and
  `NftClaims.ClaimedLeaves` on Asset Hub.

- 41d7ee8: **New package `@parity/product-sdk-nfts`: read Scarcity collections and item catalogues.**

  **Every read is paged, and `limit` omitted does not mean "everything".** It defaults to
  `DEFAULT_PAGE_LIMIT` (100) and caps at `MAX_PAGE_LIMIT` (1000), both exported. Nothing bounds how
  many collections exist or how many items a collection holds. The only ceilings the pallet has are
  index-space exhaustion, and the indices are `u32`. So a read whose default is "everything" is a
  read that works until a deployment grows and then breaks a browser tab. All three take `limit` and
  `fromId` and report `idCeiling` and `nextId`, so one pager works against any of them, and
  `nextId === null` is the only end signal.

  Three reads, all pure catalogue, with no identity, no purse and no second chain:

  ```ts
  import {
    getClaimableCollections,
    getCollections,
    getCollectionItems,
  } from "@parity/product-sdk-nfts";

  const registry = await getClaimableCollections(chain, { limit: 100 });
  // -> [{ id: 0, name: "One and only ", selection: { tag: "Random" }, itemCount: 1, owner }]

  const browsing = await getCollections(chain, { limit: 100 });
  // -> [{ id: 0, name: "One and only ", itemCount: 1, owner, selection: { tag: "Random" } },
  //     { id: 1, name: "Unregistered",  itemCount: 0, owner, selection: null }]

  const catalogue = await getCollectionItems(chain, 0, { limit: 100 });
  // -> { tag: "Found", collection: { items: [{ index, supply, liveSupply, name, imageRef, rarity, attributes }] } }
  ```

  **There is one kind of collection, and two sets of it.** `Scarcity.Collections` says a collection
  exists. `NftClaims.CollectionMinters` is the map of a second pallet, whose entry means the owner opted in
  through `set_collection_minter`, and which records how a claim picks an item. Its keys are a subset
  of the first map's, so `getCollections` is the superset and `getClaimableCollections` is what the
  registry leaves of it. How much that removes is per deployment: one carries six collections and
  registers one, another registers most of what it carries, so neither read stands in for the other.

  Reach for `getClaimableCollections` in a picker. A collection with no minter entry cannot be
  claimed into. Reach for `getCollections` to browse or audit: `selection === null` is the only
  "exists but accepts no claims" signal, with no separate boolean to drift out of sync with it.
  All three reads are a constant four storage reads per page, whatever the counts, and their bytes
  scale with the page rather than with the chain. Four reads is not four round trips: PAPI's
  `getValues` opens one storage operation per key, so the operations of a page scale with `limit` while
  its bytes do not. Prefer the registry read whenever only claimable
  collections belong in the answer.

  **`getCollections` pages by id window.**

  ```ts
  const first = await getCollections(chain, { limit: 100 });
  if (!first.ok) return;

  let page = first.value;
  const at = page.at; // pins the whole walk to one block
  for (;;) {
    render(page.collections); // 100, ascending by id
    if (page.nextId === null) break; // the only end signal
    const next = await getCollections(chain, {
      limit: 100,
      fromId: page.nextId,
      at,
    });
    if (!next.ok) throw next.error; // a failed page is not the end of the walk
    page = next.value;
  }
  ```

  Four storage reads per page, the id ceiling plus three keyed reads over the window, whatever the
  chain holds. Dumping the maps instead would cost roughly 15 MB at ten thousand collections, most of
  it discarded, since the metadata dump carries every key when only `name` is wanted.

  This works because the id space is knowable and dense: `create_collection` takes no id, so the
  runtime allocates sequentially from `Scarcity.NextCollectionId`, and `delete_collection` documents
  that identifiers are never reused. Every id is therefore readable by exact key.

  **A page comes back full.** Deleted ids are holes, and the read walks past them rather than handing
  back a short page. Ask for 100, get 100. That costs one extra record read per stretch of holes and
  nothing else, since a hole never gets a name or registry lookup. A page is short only at the end of
  the id space, or if a mostly-deleted range exhausts the scan budget, so **follow `nextId` rather
  than counting**. `nextId === null` is the only end signal.

  **Resuming by id is stable.** Ids are only ever appended, so paging forward cannot skip or
  duplicate a collection even while the chain is written to, which offset-based paging over a mutable
  set cannot promise.

  **Every read now takes an `at` option**, a `FinalizedSnapshot` from the `at` of another result, joined
  without a round trip. Separate calls otherwise pin separate blocks, which is right for unrelated
  questions and wrong for one question asked in pages: a walk over its own snapshots is not a walk of
  any single chain state. It is also how two reads are made to agree, so a catalogue read can address
  the block the listing that offered the collection read at.

  `CollectionsResult` gains `idCeiling` (the exclusive end of the id space, every collection ever
  created, holes included) and `nextId`. `getClaimableCollections` takes the same `limit` / `fromId` / `nextId`, and paging it walks the same
  id space. One difference worth knowing: the gaps its walk steps over are unregistered collections
  rather than deleted ones, of which there can be many. At one collection in fifty registered, a page
  of 10 returns 4 with `nextId` set. A short page is not the end, and on a registry that sparse the
  rest of it arrives in a few more pages.

  **`getClaimableCollections` no longer dumps chain-wide metadata.** It previously read names either
  one prefix scan per registered collection, or, above sixteen of them, as one whole-map
  `CollectionMetadata` dump carrying every key of every collection. Both are replaced by a
  single exact-key read of exactly the rows wanted, so the read is now four reads and bytes
  proportional to the registry at any size. `itemCount` from either listing read gives a collection's
  size without reading its items.

  The two disagree in one edge case, in opposite directions. A minter entry whose
  `Scarcity.Collections` record is missing comes back from `getClaimableCollections` with `itemCount`
  and `owner` `null`, and cannot appear in `getCollections`, which enumerates the records
  themselves. `pallet_scarcity::OnCollectionDeleted` clears registrations, so it should not arise.

  **`getCollectionItems` pages a catalogue the same way.** Nothing bounds the size of a
  collection. The only item ceiling the pallet has is index-space exhaustion, `TooManyItems` reads "the
  per-collection item index space is exhausted", and the index is a `u32`. So 10,000 items, roughly
  70,000 metadata rows and about 14 MB in one response, is an afternoon of work for a collection owner,
  which is why there is no read that answers with all of it.

  ```ts
  const first = await getCollectionItems(chain, id, { limit: 100 });
  // ...then follow `nextId`, passing `at` to pin the walk to one block.
  ```

  Four reads per page whatever the collection holds: the collection record, its metadata defaults,
  the item definitions in the window, and the metadata for those items. It works the same way the
  collection listing does: `delete_item` documents that item indices are never reused, so a window of
  indices is a stable page. A collection nobody created is not an error: it resolves to
  `ok({ tag: "NotFound", … })`.

  **A page carries the typed fields; `attributes` is opt-in.** `ItemMetadata` is keyed
  `(collection, item, key)`, so keys the SDK can name, `name`, `image` and `rarity`, come back for a
  whole window in one exact-key read. The keys of the open bag are unknowable in advance, so filling it
  means a prefix scan of the item metadata of the whole collection. That is still one read, but bytes
  proportional to the catalogue rather than to the page. So `attributes: true` is opt-in, and left off
  the field is `null` rather than `{}`: an empty bag would read as "this item has no metadata", a
  different claim from "this read did not fetch it". Collection defaults are inherited either way.
  `CollectionItemsResult` reports `idCeiling` (every item index ever allocated) alongside `itemCount`
  (the live definitions).

  **Display metadata comes from storage.** `Scarcity.CollectionMetadata` and `ItemMetadata` are
  merged here, with the item overriding the collection for the same key.

  **Metadata is an open schema.** The pallet stores untyped `Vec<u8>` keys to `Vec<u8>` values and nothing
  declares the keys. `name`, `image` and `rarity` are lifted into typed fields; every key is also
  passed through in `attributes`. Values decode as UTF-8 when the bytes are readable text and as
  `0x`-hex otherwise, and numbers are never parsed. On the live chain `energy` holds the two ASCII
  characters `2` and `1`, so the chain stored text there rather than a binary number. `imageRef` is
  an `ImageRef`, reporting the same bytes as `hex` and as `text` (`null` when they are not readable):
  one deployment stores a 32-byte content digest there, another an ASCII CID, and nothing
  declares which.

  **An app that prunes its own descriptors must whitelist all six entries these reads touch**:
  `Scarcity.NextCollectionId`, `Collections`, `ItemDefs`, `CollectionMetadata`, `ItemMetadata` and
  `NftClaims.CollectionMinters`, including the ones its own code never reads. A missing entry fails
  as the PAPI `Incompatible runtime entry Storage(...)`, which reads like descriptor drift. It now
  arrives as the new `NftsChainEntryError`, naming the entry in its message, carrying it on `entry`
  and the PAPI error as the `cause`.

  Each item carries `transferability`, `Transferable` or `Soulbound`, read from the same
  `Scarcity.ItemDefs` entry as `supply`, so it costs no extra read.

  **Paseo only.** `devnet-asset-hub` carries neither pallet, which `@parity/product-sdk`'s
  `src/nfts/contract.test.ts` pins as a negative control alongside the positive assertion that
  the real Paseo descriptor satisfies the structural chain contract of the package.

  Also exported from `@parity/product-sdk` as `@parity/product-sdk/nfts`.

- 41d7ee8: **`previewClaim(chain, { credit, collections })`: what one credit would mint in each collection.**

  The answer comes from `NftClaimsApi.preview_mints`, the first runtime API this package reads. It
  runs the real claim selector without spending anything, so for a `Random` collection the preview is
  the item the claim will produce, and switching collection is the only way to change it. One call
  takes the whole batch and answers positionally.

  ```ts
  const preview = await previewClaim(chain, {
    credit,
    collections: [0, 3],
    at: registry.value.at,
  });
  // -> { at, previews: [{ collection: 0, outcome: { tag: "Mints", item, via, name, rarity, imageRef } },
  //                     { collection: 3, outcome: { tag: "Fails", reason: "NoItems" } }] }
  ```

  A collection the credit cannot mint into is a `Fails` outcome with the reason the runtime gave, not
  an error, because the chain was asked and answered. The item that would mint is resolved through the
  same exact-key metadata path a catalogue page uses, so `name`, `rarity` and `imageRef` agree with
  `getCollectionItems` for the same item.

  `NftsChain` gains `assetHub.apis.NftClaimsApi.preview_mints`. A client from `getChainAPI(...)`
  satisfies it, and the fidelity guard in `@parity/product-sdk` now checks the runtime API signature
  against the descriptor the way it checks the storage entries. A hand-rolled client has to provide it.
