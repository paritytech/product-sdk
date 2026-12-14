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
import { readHonour } from "@parity/product-sdk-reputation";

const read = await readHonour(peopleChain, [subjectId]);
if (!read.ok) throw read.error;
const [{ score, votes }] = read.value.scores;
console.log(score, votes ? `${votes.up} up, ${votes.down} down` : "no counts here", read.value.at);
```

`peopleChain` is a People chain client: every product-sdk chain client fits, and
so does an object whose `raw.individuality` is a polkadot-api 3 client. Honour is
read through that raw client, untyped, through `getUnsafeApi()` and `rawQuery`,
because generated descriptors follow the live runtimes and may list a map the
runtime at the read's block does not keep.
Each read pins one finalized block and reports its hash and number. You can pass
a snapshot through `options.at` and an abort signal through `options.signal`.

Where a score comes from depends on the runtime at that block:

- A runtime that keeps `Honour.Tally` stores each subject's score there, and
  `votes` is `null`.
- A runtime that counts votes in `Honour.Counts` derives the score as
  `up - down - 1`, saturating at the bounds of an i32, as pallet-honour does,
  and `votes` holds the counts.
- Until pallet-honour has counted the votes of the upgrade to such a runtime
  into `Counts`, which it marks with storage version 2, the read fails with
  `ReputationUnavailableError`: at the block that sets the new code, and while
  its counting migration runs. Read again at a later block. No transaction
  lands while the migration runs, so a page read before it misses at most the
  votes of the block that set the new code.

A subject without votes has the default score of -1, and `votes` of 0 up and 0
down where the runtime counts them. Before the upgrade, a subject nobody voted on
and one whose votes cancel out both read -1. A stored value in another layout
fails the whole read with `ReputationDecodeError`.

`honourSubjectId` computes a subject's ID the same way the host does before it votes. A subject is one of:

- `DotNs`: a product or a person by dotNS name, such as `chess.dot`. ID: `blake2b-256("honour/subject/dotns:" ++ name)`.
- `Tag`: a word anyone can vote on, shared by every product, such as `rust`. ID: `blake2b-256("honour/subject/tag:" ++ tag)`.
- `Item`: something that belongs to a dotNS name, a product's or a person's, by that name's own ID for it, such as item `item-8f3a` of `market.dot`. ID: `blake2b-256("honour/subject/item:" ++ scope ++ "/" ++ id)`.

dotNS names are expected in the normalized form the host returns, trimmed and in lower case; a name in another form hashes to a subject without votes. On a stack with its own TLD, such as `paseo`, the host votes on a `.dot` name under that TLD, in a `DotNs` subject and in an item's `scope` alike, so pass `chess.paseo` there, not `chess.dot`. The host refuses a name under any other TLD. `STACK_TLDS` from `@parity/product-sdk-descriptors/stacks` gives the TLD of each environment. A tag must be 1 to 128 bytes of `a-z`, `0-9`, `-`, `_`, and an item ID 1 to 128 bytes of `a-z`, `0-9`, `-`, `.`, `_`, `/`. Other tags and item IDs are not normalized: `honourSubjectId` fails with `ReputationInputError`, as the host does not vote on them.

```ts
import { honourSubjectId, readHonour, type SubjectId } from "@parity/product-sdk-reputation";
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
const read = await readHonour(peopleChain, ids);
if (!read.ok) throw read.error;
```

`readHonour` reads up to `MAX_HONOUR_TALLY_READ_IDS` (1000) subjects at one block and returns them in the requested order, duplicates included. That takes one storage request on a runtime that keeps `Tally`, and two on one that counts votes: the counts and pallet-honour's storage version. Votes are cast and cleared through the host's `honour.vote` and `honour.clear` calls, not this package.

`readHonourTally` and `readHonourTallies` are deprecated for `readHonour`. They read both runtimes too, and return `HonourTally` entries, each with its own `at` and a `hasStoredTally` flag. That flag says whether the chain holds an entry for the subject: before the upgrade its `Tally` entry, which exists when the score is not -1, and after it its `Counts` entry, which exists when the subject has votes. A chain object that offers only a typed `individuality.query.Honour.Tally`, as 0.3.0 took, no longer fits: a read of any subject fails with `ReputationInputError`.

Attestation reads do not prove the author's personhood. The package does not
provide a global vote history or a combined profile view.

The same exports are available from `@parity/product-sdk/reputation`.
Run the offline example from the workspace:

```sh
pnpm --filter @parity/product-sdk-reputation-example demo
```
