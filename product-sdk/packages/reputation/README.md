# @parity/product-sdk-reputation

Create, read, and revoke attestations through the AttestationService contracts.
Read Honour scores and vote counts from a connected People chain.

The caller supplies the chains, contract addresses, schema IDs, and recipient IDs.
The package does not resolve names or classify recipients as people or apps.
Attestation recipients are H160 addresses. An Honour subject is a dotNS name, a tag or an item of a dotNS name, and its score is keyed by a 32-byte subject ID.

```ts
import { createContractRuntimeFromClient } from "@parity/product-sdk-contracts";
import { createAttestationClient, readAttestedEvents } from "@parity/product-sdk-reputation";
import { encodeAbiParameters } from "viem";

const runtime = createContractRuntimeFromClient(rawAssetHubClient, assetHubDescriptor);
const result = createAttestationClient(runtime, {
    serviceAddress,
    schemaRegistryAddress,
});
if (!result.ok) throw result.error;
const attestations = result.value;

const request = {
    schemaId,
    recipient,
    data: encodeAbiParameters([{ type: "string" }], ["Delivered as agreed"]),
    revocable: true,
    expirationTime: 0n,
    refId: 0n,
};
const submitted = await attestations.attest(request, {
    origin: productAccount.address,
    signer: productAccount.getSigner(),
    waitFor: "finalized",
});
if (!submitted.ok) throw submitted.error;
const created = readAttestedEvents(submitted.value.events, serviceAddress);
if (!created.ok) throw created.error;
```

Use a schema whose field encoding matches `data`. The package preserves opaque
bytes and all record fields, including `refId`. It does not register schemas or
apply a comment format. `attest` and `revoke` return the existing SDK transaction
result. Contract and transaction errors retain their types.

`readSchema` and `readAttestation` return `null` for missing records.
`readAttestations` reads up to 100 supplied IDs. It retains the input order,
duplicates, and missing entries. IDs from unique schemas can be hashes, so a
sequential counter cannot list every attestation. Obtain IDs from transaction
events or an application indexer. An empty event result means no matching
`Attested` event was found; it does not prove that a submitted transaction failed.

Reads default to finalized state. Writes default to best-block inclusion.
For an immediate read after a write, use `waitFor: "finalized"` or read at the
receipt's block hash. Pass the same explicit block hash to
`readAttestation` and `isActive` when comparing them. `isActive` uses the contract's
chain timestamp, including its expiration rules, rather than the device clock.
The provider must retain or serve a requested block. Host-routed reads cannot
query unpinned historical blocks through the current SDK Host provider.

`prepareAttestation` and `prepareRevocation` return calls for
`batchSubmitAndWatch`. They require the signing account's SS58 `origin` for the
dry-run and do not sign or submit. Account mapping, fees, permissions, signer
selection, and transaction approval remain with the caller. Supplying both
`gasLimit` and `storageDepositLimit` skips the contracts package's dry-run.

```ts
import { readHonourTally } from "@parity/product-sdk-reputation";

const tally = await readHonourTally(peopleChain, subjectId);
if (!tally.ok) throw tally.error;
console.log(tally.value.score, tally.value.at);
```

`peopleChain` is a People chain client. Its `raw.individuality` client reads
Honour untyped, through `getUnsafeApi()` and `rawQuery`, because generated
descriptors follow the live runtimes and may list a map the runtime at the read's
block does not keep. A client without them, or whose untyped api reports no metadata
compatibility, must supply `individuality.query.Honour.Tally` and can read only
runtimes that keep `Tally`.
Each read pins one finalized block and reports its hash and number. You can pass
a snapshot through `options.at` and an abort signal through `options.signal`.

Where a score comes from depends on the runtime at that block:

- A runtime that keeps `Honour.Tally` stores each subject's score there.
- A runtime that counts votes in `Honour.Counts` instead derives the score as
  `up - down - 1`, saturating at the bounds of an i32, as pallet-honour does.
- Until pallet-honour has counted the votes of the upgrade to such a runtime
  into `Counts`, which it marks with storage version 2, the read fails with
  `ReputationUnavailableError`: at the block that sets the new code, and while
  its counting migration runs. Read again once the migration has run.

A subject without an entry has the default score of -1. `hasStoredTally` says
whether the chain holds an entry for the subject, a tally or vote counts, so it
distinguishes absence from a stored -1. A subject with as many up as down votes
keeps its `Counts` entry, at -1.

`honourSubjectId` computes a subject's ID the same way the host does before it votes. A subject is one of:

- `DotNs`: a product or a person by dotNS name, such as `chess.dot`. ID: `blake2b-256("honour/subject/dotns:" ++ name)`.
- `Tag`: a word anyone can vote on, shared by every product, such as `rust`. ID: `blake2b-256("honour/subject/tag:" ++ tag)`.
- `Item`: something that belongs to a dotNS name, a product's or a person's, by that name's own ID for it, such as item `item-8f3a` of `market.dot`. ID: `blake2b-256("honour/subject/item:" ++ scope ++ "/" ++ id)`.

dotNS names are expected in the normalized form the host returns, trimmed and in lower case; a name in another form hashes to a subject without votes. On a stack with its own TLD, such as `paseo`, the host votes on a `.dot` name under that TLD, in a `DotNs` subject and in an item's `scope` alike, so pass `chess.paseo` there, not `chess.dot`. The host refuses a name under any other TLD. `STACK_TLDS` from `@parity/product-sdk-descriptors/stacks` gives the TLD of each environment. A tag must be 1 to 128 bytes of `a-z`, `0-9`, `-`, `_`, and an item ID 1 to 128 bytes of `a-z`, `0-9`, `-`, `.`, `_`, `/`. Other tags and item IDs are not normalized: `honourSubjectId` fails with `ReputationInputError`, as the host does not vote on them.

```ts
import { honourSubjectId, readHonourTallies, type SubjectId } from "@parity/product-sdk-reputation";
import { asProductId } from "@parity/product-sdk-host";

const subjects = [
    { tag: "DotNs", value: asProductId("chess.dot") },
    { tag: "Item", value: { scope: asProductId("market.dot"), id: "item-8f3a" } },
    { tag: "Tag", value: "rust" },
] as const;
const ids: SubjectId[] = [];
for (const subject of subjects) {
    const id = honourSubjectId(subject);
    if (!id.ok) throw id.error;
    ids.push(id.value);
}
const tallies = await readHonourTallies(peopleChain, ids);
if (!tallies.ok) throw tallies.error;
```

`readHonourTallies` reads up to `MAX_HONOUR_TALLY_READ_IDS` (1000) subjects at one block in one storage request for the map, plus one for pallet-honour's storage version on a runtime that counts votes, and returns them in the requested order. Votes are cast and cleared through the host's `honour.vote` and `honour.clear` calls, not this package.

`readHonour` reads the scores and the up and down votes of many subjects at one block, so a score and its counts come from the same state:

```ts
import { readHonour } from "@parity/product-sdk-reputation";

const read = await readHonour(peopleChain, ids);
if (!read.ok) throw read.error;
const { at, tallies, counts } = read.value;
tallies.forEach((tally, i) => {
    const votes = counts?.[i];
    console.log(tally.score, votes ? `${votes.up} up, ${votes.down} down` : "no counts");
});
```

On a runtime that counts votes, each score is derived from the counts `readHonour` returns, read once for both. On a runtime that keeps `Honour.Tally`, the scores come from `Tally` and `counts` is `null`, an answer and not an error. While pallet-honour counts the votes of an upgrade, `readHonour` fails with `ReputationUnavailableError`, as the score reads do. `readHonourCounts` reads the counts alone, and answers `counts: null` on a runtime without `Counts` and until every vote is counted into it. Both take up to `MAX_HONOUR_TALLY_READ_IDS` subjects, return entries in the order asked, read a missing entry as 0 and 0 with `hasStoredCounts: false`, and report `at` once. A `Counts` value that isn't two 32-bit unsigned integers fails the whole read with `ReputationDecodeError`.

Attestation reads do not prove the author's personhood. The package does not
provide a global vote history or a combined profile view.

The same exports are available from `@parity/product-sdk/reputation`.
Run the offline example from the workspace:

```sh
pnpm --filter @parity/product-sdk-reputation-example demo
```
