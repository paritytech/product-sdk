---
name: product-sdk-individuality
description: >
  Use when reading a person's personhood or membership standing on the individuality chain
  from a dotNS username or an account address, when reading the usernames an account holds,
  or when sending a transaction that must run under a person, lite-person or
  score-participant origin instead of an account origin. Covers readPersonhoodState,
  lookupUsername, the seven-state PersonhoodState union, the pure derivation without a chain
  client and the decode helpers for raw Score.Participants and Resources.Consumers values;
  the game surface, its prize draws, claiming and sign-up with its airdrop VRFs;
  productContext, personhoodContext, peopleRing, litePeopleRing and readScoreContext for the
  ring-VRF proof contexts; withAsPerson, withLiteAlias and the RestrictOrigins requirement
  that otherwise fails every call; the two-transaction lite personhood bind then sign-up
  flow with buildLiteAliasBindTx, readLiteSignUpRequirement and signUpWithLiteInviteTx; game
  registration in one call with registerForGame, readGameSeat, deriveSeat, bindGameSeat and the
  /host entry's hostGameRegistrationCapabilities; and full-personhood registration with
  registerMessage, Score.register and withScoreParticipant.
---

# Product SDK Individuality

Two halves, and the read half goes both ways:

- **Read a person** - for a dotNS username or an account address, what is that person's personhood state on the individuality chain, as of one pinned finalized block?
- **Read an account** - for an account, what usernames does it hold, via `lookupUsername`?
- **Write** - send a call that dispatches under a *person* origin via `withAsPerson`, or under a *lite-person* origin via `withLiteAlias`.

Package: `@parity/product-sdk-individuality` (also re-exported from `@parity/product-sdk/individuality`)

> **NOT AN AUTHORIZATION ORACLE.** This is a client-side read in a client-side library. A backend that trusts "the SDK said `Member`" is trivially spoofed. Anything gating value must verify on chain itself.

> **RETURNS A `Result`**, per the SDK-wide error model. `ok` carries the answer, `err` carries a `ProductIndividualityError`. Nothing throws.

> **`UsernameUnowned` IS A SUCCESS VALUE**, not an error. The chain was asked and answered that nobody owns that username, so it arrives as `ok({ tag: "UsernameUnowned", ... })`.

> **THE PERSONHOOD READ SHARES ONE FINALIZED BLOCK.** Two of its six underlying values move on a session cadence, so mixing blocks would silently mix eras. `readPersonhoodState` pins one block and reports it back on every result. The account to username read is a single read that cannot mix eras, so it pins nothing by default and reports no block: see [Account to Username](#account-to-username).

## Quick Start

```ts
import { getChainAPI } from "@parity/product-sdk-chain-client";
import { readPersonhoodState } from "@parity/product-sdk-individuality";

const chain = await getChainAPI("paseo");
const result = await readPersonhoodState(chain, { username: "alice.dot" });

if (!result.ok) {
  // Unreachable node, aborted signal, or the chain returned an impossible shape.
  console.error(result.error);
} else if (result.value.tag === "UsernameUnowned") {
  console.log(`nobody owns that username as of block ${result.value.at.blockNumber}`);
} else {
  const { accountAddress, state } = result.value;
  console.log(accountAddress, state.tag);
  if (state.tag === "Member") {
    console.log(`member for ${state.activeWeeks} weeks`);
  }
}
```

This package does **not** resolve a chain. It takes an already-connected client, so the environment choice stays with you — see the `product-sdk-chain-connection` skill for `getChainAPI`. Holding a PAPI client of your own instead? `fromPapi(client, api)` builds the same shape with no connection and no descriptor load:

```ts
import { fromPapi, readCurrentGame } from "@parity/product-sdk-individuality";

const game = await readCurrentGame(fromPapi(client, client.getTypedApi(people)));
```

## Two Ways In

Pass a username **or** an account, never both. An account is the cheaper form: it skips the `Resources.UsernameOwnerOf` lookup rather than adding one, which is what a profile or results screen usually wants, because it already holds an address and not a name.

```ts
await readPersonhoodState(chain, { username: "alice.dot" });   // resolves the owner first
await readPersonhoodState(chain, { account: accountAddress }); // one round trip less
```

Two consequences of the account form. `UsernameUnowned` is unreachable, since nothing was looked up, so an account with no records is `Resolved` with `NotEnrolled`. And `accountAddress` on the result is your own input echoed back, so it proves nothing about the chain: with a username, the account came from `Resources.UsernameOwnerOf`.

Passing both, or neither, is an `err` result and costs no round trip. The option type rejects the obvious literal, but not `{ username: maybeName, account: maybeAccount }` where both are `string | undefined`, so the rule is enforced at runtime.

## Account to Username

The other direction, and the one a results or profile screen needs. `lookupUsername(chain, { account })`
reads `Resources.Consumers`, which is keyed by account and carries both names plus the credibility.
The account is what a paired session already gives you as `rootAddress`.

```ts
import { getChainAPI } from "@parity/product-sdk-chain-client";
import { displayUsername, lookupUsername } from "@parity/product-sdk-individuality";

const chain = await getChainAPI("paseo");
const result = await lookupUsername(chain, { account: rootAddress });

if (!result.ok) {
  console.error(result.error);
} else if (result.value === null) {
  console.log("this account has no consumer record");
} else {
  console.log(displayUsername(result.value)); // the claimed name, else the lite one
}
```

> **NO RECORD IS `ok(null)`**, not an error. The chain was asked and answered.

> **THIS READ REPORTS NO BLOCK.** With no `at` it reads the finalized head at call time, so the answer
> is final, but nothing tells you which block it came from and two calls can land either side of a
> block boundary. When a username has to agree with a personhood answer, pass `at` the `at.blockHash`
> from the `readPersonhoodState` result.

Four things the chain guarantees, all worth knowing before you render any of this:

| | |
|---|---|
| `liteUsername` | always present, always `<letters>.<digits>`, for example `example.07` |
| `fullUsername` | the claimed bare name, letters only, no dot. Present exactly when the person claimed one |
| eligibility | `canClaimFullUsername(record)` is `fullUsername === null`, which is the literal precondition the claim extrinsic checks |
| `credibility` | `{ tag: "Lite" }` before a claim, `{ tag: "Person", alias, lastUpdate, demoted }` after |

**A `demoted` person is still a `Person`, and still has their full username.** Demotion rewrites only
that flag, so `credibility.tag === "Person"` on its own does **not** mean "in good standing".

**And neither does `demoted: false`.** The chain sets that flag only when somebody submits
`demote_auth_expired`, and nothing submits it automatically, so a person whose authorization expired
days ago still reads as `demoted: false` until someone bothers. Use `credibility.lastUpdate`, seconds
since the epoch, against the chain's `PersonAuthDuration` if you need to know whether the
authorization is current. This package does not read that constant, so it hands back the timestamp
rather than a verdict.

`usernameBase("example.07")` gives `"example"`, the name a claim would suggest. It is a suggestion,
not an entitlement: an account may hold a reservation for a different name, and the reservation is
what the chain honours.

`displayUsername` is the same rule the host applies when it computes
`account.getUserId().primaryUsername` from this record at session-pairing time. For the signed-in
user the two should agree; if they disagree, the session snapshot is older than the chain.

## The Seven States

`result.value.state` is a closed union discriminated by `tag`.

| `tag` | Means | Payload |
|---|---|---|
| `NotEnrolled` | No participant record and not a Lite person — unknown to both pallets | — |
| `Lite` | Present in `PeopleLite.LitePeople` with no participant record | — |
| `Candidate` | Enrolled and accruing score, personhood not yet reached | `score`, `personhoodThreshold` |
| `MembershipReady` | Personhood reached, recognition not yet granted | — |
| `Member` | Full member in good standing | `activeWeeks`, `lastAttendedGame` |
| `Caution` | A member whose **next** absence would breach the grace policy | `misses`, `allowedMisses`, `window`, `lastAttendedGame` |
| `Suspended` | Suspended by the chain, or recognized without personhood | — |

Three rules that are not obvious from the table:

- **A participant record always beats Lite.** `Lite` applies only when there is no record at all.
- **External recognition is permanent.** An externally-recognized person stays `Member` even when the personhood flag is unset, and is never cautioned.
- **`Suspended` is also the fail-safe.** "Recognized without personhood" is inconsistent state; the derivation returns `Suspended` rather than throwing, so a caller never has to render a broken state.

## The Result Shape

```ts
type PersonhoodResult =
  | { tag: "UsernameUnowned"; at: FinalizedSnapshot }
  | {
      tag: "Resolved";
      at: FinalizedSnapshot;          // { blockHash, blockNumber }
      accountAddress: string;         // the username's owner, or the account you passed
      alias: string | null;           // contextual People alias, or null
      state: PersonhoodState;
      metrics: PersonhoodMetrics;     // the numbers behind the state, in every state
      participant: PersonhoodParticipant | null; // the decoded Score.Participants record
    };
```

`at` is on both arms, so you can cache against it or compare two results and know which is newer. The whole union sits inside `result.value`.

The alias is read from **both** `People.AccountToAlias` and `PeopleLite.AccountToAlias`, preferring the former. A Lite person's alias lives in the second, and without it the alias-keyed participant lookup would never run for them.

## The Metrics

Every `Resolved` result carries `metrics` as well as `state`, from the same pinned block and at no extra read:

```ts
interface PersonhoodMetrics {
  score: number | null;          // null with no participant record
  personhoodThreshold: number;   // the score at which personhood is reached
  misses: number | null;         // absences in the current window, null with no record
  allowedMisses: number;         // how many of `window` may be absences
  window: number;                // how many recent games the policy looks at
}
```

Why it exists: the state variants only carry numbers where the derivation needed them, so `Candidate` has a score and `Member` does not. A progress bar wants the score in every state, and `metrics` is that, with no switch on the tag.

> **`metrics.misses` IS NOT `Caution.misses`.** The metric is what the window holds **now**. `Caution.misses` is a projection, what it would hold after **one more absence**, because that is what the grace policy is evaluated against. On a history of `0b11001111` they are 2 and 3. A screen showing "you have missed 2 of the last 8 games" wants the metric.

If you do your own reads instead, `missesInWindow(history, window)` is exported so you can produce the same number, and the attendance history defaults to all-attended on chain, so a new participant reads as zero misses rather than eight.

## Cancellation

```ts
const controller = new AbortController();
const result = await readPersonhoodState(chain, {
  username: "alice.dot",
  signal: controller.signal,
});
```

The signal is checked before the first call and then forwarded into every underlying pull, so an already cancelled read costs no round trip. A cancellation arrives on the `err` channel like any other failure. **No deadline is applied**, so wrap the call yourself if you need one.

## Using the Derivation Without a Chain

The state machine is pure and exported separately, so you can derive a state from a snapshot you already hold — no chain client, no host container. This is the entry point for callers doing their own reads.

```ts
import {
  derivePersonhoodState,
  decodeAbsenceGracePolicy,
  toPersonhoodParticipant,
} from "@parity/product-sdk-individuality";

const state = derivePersonhoodState({
  isLitePerson: litePersonValue != null,
  participant: rawParticipant == null ? null : toPersonhoodParticipant(rawParticipant),
  personhoodThreshold,                                   // Score.PersonhoodThreshold
  policy: decodeAbsenceGracePolicy(absenceGraceRatio),   // Score.AbsenceGraceRatio
});
```

## Chain Data Gotchas

Two traps the compiler cannot catch, both verified against the committed metadata:

- **`Score.PersonhoodThreshold` is a `u8` on paseo and previewnet, a `u32` on devnet.** PAPI types both as `number`, so a width mistake typechecks *and* passes tests. Nothing guards this one, so read it at the right width.
- **`Score.AbsenceGraceRatio` byte order is `(allowed_misses, window)`.** The metadata tuple is anonymous, so the order comes from the pallet's doc comment, not the type. Use `decodeAbsenceGracePolicy` rather than parsing the hex yourself: it enforces the runtime's own invariants (`window <= 8` and `allowedMisses < window`), so a swapped order fails loudly instead of silently disabling `Caution` for everyone.

Unknown `streak` or `recognition` variants throw `IndividualityDecodeError` rather than mapping to something plausible — the pallet is under active development, and a variant added by a runtime upgrade should fail loudly.

> **`Score.Participants` IS READ THROUGH THE RAW CLIENT.** People runtimes from individuality-community#270 on store `Recognized { id, newly_recognized }` where older ones store `Recognized(id)`, and PAPI's typed API rejects either descriptor against the other runtime. `IndividualityChain`, `RegistrationEligibilityChain`, `ClaimChain`, `SignUpChain` and `ParticipantWatchChain` therefore read it through `raw.individuality.getUnsafeApi()`, and `toPersonhoodParticipant` decodes both shapes. `fromPapi(client, api)` and `@parity/product-sdk-chain-client` both put the `PolkadotClient` there; a chain built by hand needs it too.

`PersonhoodParticipant.newlyRecognized` is that flag: `true` from the player's `Score.register` until the game next sets their attendance, and always `false` on an older runtime. It matters at game sign-up, below.

## Error Handling

```ts
import { isErrorOf } from "@parity/result";
import {
  ProductIndividualityError,     // package base, carries any other failure as `cause`
  IndividualityDecodeError,      // the chain returned an impossible shape
} from "@parity/product-sdk-individuality";

if (!result.ok) {
  if (isErrorOf(result.error, IndividualityDecodeError)) {
    // The chain and the committed metadata disagree.
  } else {
    // Transport, cancellation, or the pinned block aged out. `cause` has the original.
    console.error(result.error.cause);
  }
}
```

Both implement the cross-package `SdkError` marker, so `isSdkError(e)` from `@parity/product-sdk-errors` recognizes them. Error messages are fixed strings and never interpolate chain data.

## The Game and Its Prize Draws

Reading the game, its draws, and whether you won one. Every read pins a single finalized block and reports it, for the same reason the personhood read does.

```ts
import { readCurrentGame, readPrizeStatus } from "@parity/product-sdk-individuality";

const game = await readCurrentGame(chain, {
  players: [{ tag: "Account", accountAddress }, { tag: "Alias", alias }],
});
if (game.ok && game.value.tag === "Running") {
  console.log(game.value.game.phase, game.value.game.nextDeadline);
  console.log(game.value.registration.tag); // Registered | NotRegistered | Unregistered | Unknown | Unchecked
}

const status = await readPrizeStatus(chain, {
  registrant: { tag: "Account", accountAddress },
});
if (status.ok && status.value.tag === "Draws") {
  for (const draw of status.value.draws) {
    if (draw.outcome.tag === "Won") console.log(draw.eventId, draw.phase);
  }
}
```

> **PASEO ONLY.** The committed devnet metadata predates this work: one optional prize per schedule instead of a draw list, no `airdrops_scheduled`, and a 28-byte event-id base against paseo's 27. A devnet client fails `GameChain` and the umbrella contract test asserts that on purpose.

> **REGISTRATION IS PER KEY, ANSWERED ONCE.** One person is keyed twice in `Game.Players` — by account and, once recognized, by alias — so pass every key you hold in `players`; any hit is `Registered`. A key that signed up and then left with `Game.unregister` is `Unregistered`: not playing, and unable to sign up again until the game ends. A key read that fails is `Unknown`, never `NotRegistered`, and does not fail the game read. Leave `players` out and it is `Unchecked`; that path only needs `GameChain`, the other needs `GamePlayersChain` too.

> **`Game.Players` IS READ THROUGH THE RAW CLIENT.** People runtimes from individuality-community#254 on store `registration: NotRegistered | Registered | Unregistered` where older ones store `registered: bool`, and PAPI's typed API rejects either descriptor against the other runtime. `GamePlayersChain`, `SignUpChain` and `PlayerWatchChain` therefore read it through `raw.individuality.getUnsafeApi()`, and accept both shapes. `fromPapi(client, api)` and `@parity/product-sdk-chain-client` both put the `PolkadotClient` there; a chain built by hand needs it too.

> **NO GAME RUNNING IS A SUCCESS VALUE.** One game exists at a time and each is killed when it ends, so `BetweenGames` and `NoGame` are the normal state, not errors. Both carry `lastGameIndex`, which is the index a late claim is keyed by.

> **A DRAW NOT IN STORAGE IS A SUCCESS VALUE TOO.** It arrives as `phase: "Gone"`, the steady state for every past draw once the lifecycle cleans it up. It is not evidence the draw existed: an id that was never scheduled answers identically.

> **EVENT IDS GO BOTH WAYS, AND WHICH ONE YOU NEED DEPENDS ON HOW YOU GOT THE ID.** *Deriving* goes index → id and touches no chain — `gameAirdropEventIds` for a game's draws, `peopleAirdropsEventId` for a `PeopleAirdrops` draw. *Decoding* goes id → index, and is what you need when the id came out of `Airdrop.Events.getEntries()`: you never derived those, so you cannot re-derive them. `parsePeopleAirdropsEventId(eventId)` returns the draw index, or `null` for anything that is not a `PeopleAirdrops` id. Do not enumerate forward instead — `PeopleAirdrops.NextDrawIndex` is a monotonic high-water mark and finished draws are reaped, so building ids `0..next` costs one read per index ever scheduled, nearly all absent. And that map holds **both** schedulers, so a `Game` id reaching the parser is ordinary input: `null` is an answer, not a failure.

### Claiming a prize

```ts
import { readClaimEligibility, claimPrizeTx, confirmClaim } from "@parity/product-sdk-individuality";
import { submitAndWatch } from "@parity/product-sdk-tx";

const check = await readClaimEligibility(chain, { gameIndex, airdropIndex, registrant });
if (check.ok && check.value.claimable) {
  await submitAndWatch(claimPrizeTx(chain, { gameIndex, airdropIndex, beneficiary }), signer);
}
```

> **`claim_airdrop` HAS SIX GATES AND ONLY TWO ARE ABOUT PERSONHOOD.** Checking recognition alone still gets you `NotClaiming`, `ClaimingWindowClosed`, `AssetNotEnabled` or `NoSuchWinner` from the chain with nothing local to explain them. `ClaimEligibility.blockers` reports every cause, not the first, so a UI does not send someone to fix the wrong thing.

The nine reasons a claim can be blocked, in the shape the seven personhood states use above:

| `blockers[].tag` | Means |
|---|---|
| `NotAParticipant` | No `Score.Participants` record at all |
| `NotRecognized` | Neither recognized nor over the personhood threshold |
| `Suspended` | Recognition is suspended, which is not the same as never having had it |
| `DidNotAttendThisGame` | `last_attended_game` is not this game. Covers never attended, attended an earlier one, or played again since. Compare `lastAttendedGame` to the game index to tell which |
| `DrawNotClaiming` | The draw is not taking claims. `phase` says where it is instead |
| `ClaimWindowClosed` | Past the draw's `end_time` |
| `PrizeAssetDisabled` | The prize asset was disabled for airdrops. Nothing the player can do |
| `NoPrize` | No winning entry, which includes already claimed |
| `OutcomeUnchecked` | The draw was read without a registrant, so winning was never checked |

`AirdropPhase` is `Upcoming`, `Registering`, `Drawing`, `Claiming`, `Settling` or `Gone`, where `Gone` is the row's absence rather than a chain status. `confirmClaim` answers `Claimed`, `Pending` or `Unknown`, the last when the row is gone but the draw has also left `Claiming`, so the lifecycle may have swept it instead.

> **A REFUSED CLAIM COSTS A FEE.** `Pays::No` applies only on success, so a claim this library green-lights and the chain rejects costs the player money. That is why all six gates are pre-checked.

> **THE DEADLINE IS NOT A TIMESTAMP.** Attending the next game overwrites `last_attended_game` and closes the claim, usually well before the draw's `end_time`. `ClaimWindow` reports `closesOnNextAttendance` next to `endTime` because a countdown alone misleads.

> **THERE IS NO SUBSCRIPTION, AND NONE IS NEEDED.** A successful claim removes the `Winners` row, so `confirmClaim` re-reads it: a ticket still present means the claim has not landed. That survives a reload, a dropped socket and a closed tab, which a watch does not. Persist the ticket when you claim, it is the only local evidence separating "claimed" from "never won".

### Game and Prize Gotchas

- **`NotWon` means three things.** Not drawn yet, did not win, or won and already claimed, since claiming removes the row. `phase` separates the first from the rest; only a kept ticket or the `PrizeClaimed` event separates the last two.
- **A past game's draw count is unreadable.** `airdrops_scheduled` lives on `Game.Game`, which holds only the running game, but claims outlive their game. Capture the count while the game runs and pass it as `game: { index, airdropsScheduled }`. There is no probe fallback, because a cleaned-up draw and one that never existed answer identically.
- **The prize is a foreign asset.** `prize.assetId` is an XCM location, so formatting `assetAmount` with the chain's own `tokenDecimals` is wrong. Read `Assets.Metadata` for that id.
- **`winnerCapPermill` is parts per million**, not a count and not a percent.
- **`Status` counters are absent, not zero,** in the states that have not computed them. A `Finalizing` draw did have participants; the chain stopped reporting the figure.
- **A running game's boundaries are stored, an upcoming one's are projected.** Governance can move the phase durations, so re-deriving a running game's boundaries would contradict storage. `GameTimeline` appears only on an upcoming schedule.
- **`readDrawRegistration` is a prefix scan.** It answers "am I in tonight's draw" before the draw runs, which no point read can, but its cost grows with the participant count. Not for polling.
- **`Score.Participants` spells the alias variant `Person`** where the airdrop registration entry calls it `Alias`. The wrong spelling reads nothing and looks like a missing record.

### Signing Up for the Game

Sign-up and draw entry are one extrinsic: `sign_up_with_account` takes `airdrops: Option<AirdropVrfs>`, one VRF per scheduled draw. Read the requirement, mint the VRFs, build the call. **Gate the sign-up on `canSignUp` and only the minting on `canEnterDraws`**, or a recognized player is never signed up at all.

```ts
import {
  readGameSignUpRequirement,
  mintAccountAirdropVrfs,
  mintAliasAirdropVrfs,
  peopleRing,
  signUpWithAccountTx,
} from "@parity/product-sdk-individuality";
import { submitAndWatch } from "@parity/product-sdk-tx";

// `accounts.signVrf` takes the account first and returns a Result, so it needs
// this adapter. `txSigner` is the ordinary transaction creator, not the same object.
const vrfSigner = {
  signVrf: (label, items) =>
    accounts.signVrf(account, label, items).match(
      (sig) => sig,
      (cause) => { throw cause },
    ),
};

const req = await readGameSignUpRequirement(chain, { registrant, keyType: "sr25519" });
if (!req.ok || !req.value.canSignUp) return;

let airdrops;
if (req.value.canEnterDraws && req.value.variant === "Account") {
  const vrfs = await mintAccountAirdropVrfs(vrfSigner, {
    eventIds: req.value.eventIds,
    publicKey: account.publicKey,
  });
  if (!vrfs.ok) return;
  airdrops = vrfs.value;
} else if (req.value.canEnterDraws) {
  // Recognized: one People-ring proof per draw, in the game's product context.
  // The People member key is `(peopl.<tld>, Index 0)`; list it first, keys
  // register lazily. `productId` is `Game.product_name` under the network tld.
  const vrfs = await mintAliasAirdropVrfs(
    (context, message) =>
      accounts.createRingVRFProof(peopleKey, context, peopleRing(genesis), message).match(
        (proof) => proof,
        (cause) => { throw cause },
      ),
    { eventIds: req.value.eventIds, registrant, productId: "dim2.paseo" },
  );
  if (!vrfs.ok) return;
  airdrops = vrfs.value;
}

await submitAndWatch(
  signUpWithAccountTx(chain, {
    identifierKey,
    airdrops,
    airdropsScheduled: req.value.airdropsScheduled,
  }),
  txSigner,
);
```

> **PASEO ONLY, AND DEVNET FAILS SILENTLY.** Devnet's call takes `airdrop`, singular, where paseo takes `airdrops`. PAPI encodes the object it is handed, so on devnet `airdrops` drops to `undefined` and the player signs up entering **no draw at all**, with no error on any channel. The umbrella contract test asserts a devnet client fails `GameChain & SignUpChain` so a re-pin breaks a build rather than a product.

> **`sign_up_with_account` SEATS A NEW ACCOUNT ONLY WHERE THE RUNTIME HAS A DEPOSIT.** People runtimes before individuality-community#284 hold `Game.PlayDepositAmount` from a new or archived account. Later ones have no deposit, no invite tickets and no `Game.PlayDepositAmount`: the call takes an **active player** only (a `Game.Players` record exists) and refuses anyone else with `Game.NotActivePlayer`. A new or archived account signs up as a lite person with `signUpWithLiteInviteTx`, or as a full person with `sign_up_with_alias`. `readGameSignUpRequirement` names `NotActivePlayer` for an account registrant the call would refuse, and `readSignUpFunds` returns `deposit: null` on such a runtime; both read the entry through `raw.individuality.getUnsafeApi()`, so they answer with any descriptors.

> **THE VARIANT IS NOT YOURS TO PICK.** The chain reads `Score` recognition and rejects the other with `InvalidAirdropVrfVariantForRecognition`: not recognized takes `Account`, recognized takes `Alias`. `is_recognized()` covers only `Recognized` and `ExternallyRecognized`, so a **`Suspended` player takes the account path**. Recognition is only half the gate: the account arm also destructures the origin, so a **person** who is not recognized satisfies neither arm and cannot enter any draw.

> **A NEWLY RECOGNIZED PLAYER STILL ENTERS WITH `Account`.** `Score.register` only queues the member key for a ring, so right after it the player cannot build the `Alias` proofs. People runtimes from individuality-community#270 on therefore take either variant from a player whose `newlyRecognized` is set, until the game next sets their attendance. The requirement read names `Account` for them, and `registerForGame` signs VRF tickets accordingly. It names `Alias` only for a newly recognized player who cannot mint `Account` VRFs: an alias registrant, or a `keyType` other than `sr25519`. On an older runtime nobody is newly recognized, and a just-registered player gets `Alias` as before.

> **A RECOGNIZED PLAYER ENTERS WITH PEOPLE-RING PROOFS, AND THE HOST DECIDES WHO MAY MINT THEM.** Since People runtime 3004000 the chain verifies each `Alias` proof in the product context `blake2b_256("product/" ++ product_name ++ "." ++ tld ++ "/" ++ event_id)`, `Game.product_name` being `dim2`, which is exactly what a host mints for `createRingVRFProof(peopleKey, { productId: "dim2.<tld>", suffix: Raw(eventId) }, peopleRing(genesis), message)`. `mintAliasAirdropVrfs` drives that: it signs the registration entry (`1u8 ++ account_id`, or `0u8 ++ alias`), checks the returned context against the one computed offline, and refuses proofs that disagree on `ring_index`/`revision`, since the arm carries one pair for all draws. The People member key belongs to `peopl.<tld>`; a product that is not the personhood product needs that product's manifest grant, and the host refuses a caller without one. No chain read sees that, so there is no blocker for it: the refusal arrives from the mint, on the `err` channel. Spell `productId` lower case, exactly; the chain hashes the raw string. (Before 3004000 the context was a static prefix no host could mint, and `AliasVrfsUnavailable` said so; that tag is gone.)

> **`sign_up_with_alias` STILL CANNOT BE ASSEMBLED.** Its `sig`, the statement-account proof, is a bare `blake2_256` hash, and the signer factories' `signBytes` (`signRaw`) `<Bytes>`-wraps it. `accounts.signRawUnwatermarkedDeprecated(account, data)` and its `…WithLegacyAccount` twin sign the bytes unwrapped — that is the escape hatch People chain's `Resources.register_person` uses, and it needs a host on `@parity/truapi` 0.16.0+ — but `withAsPerson` only gives the origin, and that `sig` argument still has no source here. The example in the write section shows the origin, not a working flow.

The nine reasons a sign-up or its draw entry can be blocked:

| Tag | Means |
|---|---|
| `NoGameRunning` | `Game.Game` is empty, the normal state between games |
| `NotInRegistration` | The game left its registration phase |
| `RegistrationEnded` | Past `registrationEnds`, still in the phase: the offchain worker moves phases on its own schedule |
| `AlreadyRegistered` | `Game.Players[who]` is `Registered` |
| `UnregisteredFromGame` | `Game.Players[who]` is `Unregistered`: the player left this game, and cannot sign up again until it ends |
| `NotActivePlayer` | No `Game.Players[who]` for an account, on a runtime without the play deposit: `sign_up_with_account` takes an active player only there. Never in the lite read, whose call seats exactly that account |
| `AccountVrfsNeedAnAccount` | Draws only. A person who is not recognized: the account arm needs an account origin, the alias arm needs recognition, so the chain takes neither |
| `NoDrawsScheduled` | Draws only. Nothing scheduled, so anything but `None` fails the count check |
| `NotSr25519` | Draws only, and only if you passed `keyType` and the variant is `Account`. Another scheme cannot mint `Account` VRFs; the `Alias` arm's proofs come from the People key, so the account's scheme does not matter there |

The first six stop the extrinsic; the last three stop only the draw entry. `canSignUp` and `canEnterDraws` are the split.

### Sign-Up Gotchas

- **Derive the event ids from one block.** An id built from one game's index and another's count addresses a draw that does not exist. Use the `eventIds` the read returns. Going the other way — an id you swept out of `Airdrop.Events` rather than derived — is `parsePeopleAirdropsEventId`, see [The Game and Its Prize Draws](#the-game-and-its-prize-draws).
- **The entry count must equal `airdropsScheduled` exactly.** A mismatch fails the whole sign-up, deposit included. `Some([])` is not `None`: omit `airdrops` to enter no draw.
- **Only sr25519 accounts can take the account path.** The pallet reinterprets the account id **as** the public key, and nothing on chain records the scheme, so the SDK cannot check it unless you pass `keyType`.
- **The transcript binds the signing key.** The `signer` item must be the account that signs the sign-up, not another key the player holds.
- **A rejected sign-up costs a fee.** `Pays::No` applies on success only, and the airdrop registration rides inside the same extrinsic, so one bad VRF entry loses the game sign-up too. Read the blockers before submitting.
- **No local VRF verification exists.** One bad entry fails everything, but schnorrkel verification is not in this workspace. What it would catch is the wrong key, which the transcript already binds.

### Registering in One Call

Every product that signs a player up takes the same steps: read the seat, bind the lite alias when the free route needs it, decide the draw entries, sign up. `registerForGame` runs them in that order, so the game's app, its chat worker and the personhood product all sign players up the same way. Reach for the pieces above only when you need a step on its own.

```ts
import { fromPapi, readGameSeat, registerForGame, registrationRetryDelay } from "@parity/product-sdk-individuality";
import { hostGameRegistrationCapabilities } from "@parity/product-sdk-individuality/host";

const caps = await hostGameRegistrationCapabilities({ tld: "paseo" });
if (!caps.ok) return;

const outcome = await registerForGame(fromPapi(client, api), caps.value, {
  tld: "paseo",
  identifierKey,                       // 65-byte P-256 key the game uses at game time
  onStage: (stage) => show(stage),     // "seat" | "bind" | "draws" | "sign" | "broadcast"
});
if (!outcome.ok) {
  const e = outcome.error;             // GameRegistrationError (GameSeatBindError for the bind)
  send(e.report);                      // how far it got, for telemetry
  if (e.retryable) retryIn(registrationRetryDelay(failures));  // the call resumes where it stopped
  return;
}
send(outcome.value.report);
switch (outcome.value.kind) {
  case "registered":             // route + what the draws carried
  case "already-registered":     // also what a race with another product ends in
  case "unregistered-from-game": // left this game with `Game.unregister`: no sign-up until it ends
  case "not-open":               // no game, or past registration, by the chain's clock
  case "unfunded":               // deposit route, `missing` short
  case "ineligible":             // no deposit on this runtime, and neither an active player nor a lite person
}
```

| Step | What runs | Notes |
|---|---|---|
| Seat | `readGameSeat`: `readLiteSignUpRequirement` + `readSignUpFunds` at best, judged by `Timestamp.Now`, folded by `deriveSeat` | Route `returning`, `free` or `deposit`, or why there is none: `unfunded`, or `ineligible` on a runtime without the deposit (`funds.deposit` and `required` are `null` there), where only an active player or a lite person has a route. Show it with `readGameSeat` alone |
| Bind | `bindGameSeat`: a current binding resolves at once, and a stale one is bound again with a fresh proof (`registerForGame` never binds a stale one: the sign-up's revised leg re-points it); a lite person's own account, a binding in another context, a pinned seat or an underivable context are refused before any proof; otherwise `buildLiteAliasBindTx`, the `Game.LiteInvites` pin check, a raw submit | `AliasAccountAlreadySet` counts as bound. A bind no block holds after `timeoutMs` (120 s) fails with `Timeout` and `landingUnknown`. A permanent refusal seats the player on the account route instead, which a runtime without the deposit has only for an active player: anyone else ends `ineligible` |
| Draws | The requirement's `eventIds` and `airdropsScheduled`, each draw's status decoded with `statusTag`/`airdropPhase` at best; waits a block at a time for a draw not open yet, never into the last 15 s of registration | A refused ticket or proof is not asked for again: the sign-up goes without it, and `DrawOutcome.kind` says why |
| Sign | `signUpWithLiteInviteTx` under `withLiteAlias` (`AliasWithAccountRevised` on a stale binding), or `signUpWithAccountTx` under `withScoreParticipant` / plain, handed to `submit` | Resolves at the best block by default, as `tx` does; pass `waitFor: "finalized"` when the answer must not be undone. `AlreadyRegistered` from the chain is success |

> **RETRY BY CALLING AGAIN.** Every step reads the chain before it acts, so a second call resumes: a bind that landed is not sent again and a sign-up that landed is `already-registered`. Check `retryable` first (a declined signature, a closed registration or a pinned seat never are), wait `registrationRetryDelay(failures)` (5 s, 15 s, 45 s, 2 min, 5 min), and never pass a cached `seat` on a retry.

> **ONE ACCOUNT FOR EVERY PRODUCT.** The game account is `gameProductId(tld)` at `GAME_ACCOUNT_INDEX` (0, the host's default product account). The host adapter asks for that unless you pass `accountIndex`; every product that signs the same player up must use the same index, or they sign up two different accounts. A product other than the game product signs as it only under the game product's `context` grant, and proves with the personhood keys only under the personhood product's.

> **THE IDENTIFIER IS WHOEVER REGISTERS.** `identifierKey` is rewritten on every sign-up, and no call changes it afterwards. A product that registers for the game must pass a key whose private half the game product can use at game time.

> **CAPABILITIES, NOT A HOST.** The main entry imports neither `@parity/product-sdk-host` nor `@parity/product-sdk-tx`. `GameRegistrationCapabilities` carries the account, its signer, `submit`, `signVrf`, an optional `verifyVrf`, and the personhood prover. `hostGameRegistrationCapabilities` builds them with `tx`'s `submitAndWatch` as `submit`; a worker that cannot load `tx` passes its own. Through the umbrella it is `@parity/product-sdk/individuality/host`.

> **A CODE IS A NAME, NEVER FREE TEXT.** A `GameRegistrationError`'s `code` (and the report's `signUp.code` and bind `code`) is the chain's own error name (`NoRegistration`, `AccountInUse`, `Custom(172)`) or one of the package's: `Timeout`, `Aborted`, `SigningRejected`, `HostRefused`, `Network`, `Dropped`, `InvalidSignUp`, `StaleAliasNeedsLiteKey`, `NoPersonhoodProver`, `Unknown`. Group telemetry and branch on it; what the error said is in `message`, the original in `cause`.

## Proof Contexts and Ring Locations

Before a product mints any ring-VRF proof it needs two things the chain will not hand it: the **32-byte context** the proof must be minted in, and the **ring** the proof comes from. Both are pure derivations — no client, no host, no round trip — so a product can predict them offline and compare against what the host actually returned.

Every context a host will sign under, and every context a product-derived runtime accepts, is:

```
blake2b-256("product/" ++ productId ++ "/" ++ suffix_bytes)
```

where `suffix_bytes` expands the RFC-0024 selector: `Index(n)` becomes `n` as u32 LE followed by `blake2b-256("product-account-index")[..28]`, and `Raw(bytes)` is the 32 bytes verbatim.

```ts
import {
  personhoodContext,
  productContext,
  contextSuffixBytes,
  PERSONHOOD_CONTEXT_INDEX,
} from "@parity/product-sdk-individuality";

const context = productContext("dim2.dot", { tag: "Index", value: 0 });
const scoreContext = personhoodContext("paseo", "score");
```

> **PRODUCT IDS ARE ALWAYS FULL DOTNS IDS, AND THERE IS NO DEFAULT TLD.** The TLD belongs to the network, so `peopl.testnet` and `peopl.paseo` are two different 32-byte contexts. Take it from configuration or from the chain — never hardcode it, and never assume `.dot`.

The personhood product owns five context allocations. Only three of them are readable from metadata; `resources` and `dotnsGateway` exist as plain `impl` functions on the runtime, so `personhoodContext` is the only way to get them.

| Name | Index | Published as a constant |
|---|---|---|
| `score` | 0 | `Score.score_context` |
| `resources` | 1 | no |
| `peopleLiteAuth` | 2 | `PeopleLite.auth_context` |
| `dotnsGateway` | 3 | no |
| `peopleAirdrops` | 4 | `PeopleAirdrops.people_airdrops_context` |

### The two rings

`peopleRing(genesisHash)` and `litePeopleRing(genesisHash)` build the `RingLocation` that `registerRingVrfKey`, `listRingVrfKeys` and `createAccountProof` address. They differ only in their `CollectionId` junction, which `ringCollectionId` builds as the human-readable name space-padded to 32 bytes.

```ts
import { peopleRing, litePeopleRing } from "@parity/product-sdk-individuality";

const ring = litePeopleRing(genesisHash);
```

No `PalletInstance` junction is emitted, and that is deliberate: every host resolves the `Members` pallet by name, and treats the junction as an optional cross-check when present.

> **A LISTED KEY MAY SPELL ITS RING THE OTHER WAY.** `listRingVrfKeys` returns each key's rings as declared, and the Android host declares the personhood keys with the `Members` pallet's index in front, read from its runtime. `findRingVrfKeyHandle` compares exactly, so a bare ring misses them. The `/host` adapter matches on chain and `CollectionId` instead, prefers an exact match, picks no key when the matches name two different pallets, and proves under the ring as the key declares it. Never hard-code the pallet index: it moves with the runtime.

### Checking the chain agrees

`readScoreContext` reads `Score.score_context` and checks it is the product derivation of `peopl.<tld>/Index(0)`. A runtime publishing something else publishes a context no stock host can mint, and that arrives as `NotProductDerived` on the **ok** channel — an answer, not a failure.

```ts
const score = await readScoreContext(chain, { tld: "paseo" });
if (score.ok && score.value.tag === "ProductDerived") {
  // mint proofs in { productId: score.value.productId, suffix: Index(0) }
}
```

> **`NotProductDerived` IS A HARD STOP.** Do not build the proof leg. The chain rejects it as `InvalidTransaction::Call` with nothing local to read.

Where the TLD comes from is part of the chain's type, not a runtime fallback, so a chain that cannot supply one is a compile error rather than a surprise:

| Contract | Suffix source | Which chains |
|---|---|---|
| `NetworkSuffixChain` | `NetworkSuffix.NetworkSuffix` storage, read at a pinned block | none yet; the pallet is testnet-only upstream |
| `LegacySuffixChain` | the `Score.Suffix` constant | previewnet only, and gone on its next upgrade |
| neither | the `tld` option | everything else, production included |

Composing this with other reads? Use `runScoreContextRead(chain, options, snapshot)` and pass the block you already pinned, exactly as `readPrizeStatus` does with `runDrawRead`. Calling `readScoreContext` inside a composed read pins a second block, and the stored suffix can move between them.

## Acting As a Person (Write)

`withAsPerson` wraps a signer so the call dispatches under a person origin. It returns a `CommonSignerTxCreator`, so submission stays with `@parity/product-sdk-tx` and nothing about `submitAndWatch` changes.

```ts
import { submitAndWatch } from "@parity/product-sdk-tx";
import { withAsPerson } from "@parity/product-sdk-individuality";

const signer = withAsPerson(accounts.getProductAccountSigner(account), {
  tag: "AliasWithAccount",
});

const result = await submitAndWatch(
  api.tx.Game.sign_up_with_alias({ identifier_key, statement_account, sig }),
  signer,
);
```

> **`RestrictOrigins` MUST BE `true`, AND THIS PACKAGE DOES IT FOR YOU.** PAPI defaults that extension to `false`, and `false` against a person origin is an immediate `InvalidTransaction::Call` from the origin-restriction pallet — before your call runs, with no dispatch error to read. If you build the extension by hand instead of using `withAsPerson`, this is the one nobody guesses.

> **THE PROOF MESSAGE IS NOT YOURS TO CHOOSE.** It is blake2-256 of the *call implication*: the pipeline version, the call data, and every extension after `AsPerson`, which includes the nonce, the era and the tip. `withAsPerson` computes it and hands it to your `createProof` callback. A proof over anything else fails on chain as a bad proof.

> **THIS ONE THROWS, IT DOES NOT RETURN A `Result`.** Unlike the read half, failures surface as a thrown `AsPersonError`, because they happen inside a PAPI 3 `TxCreator` where there is no `Result` channel. `submitAndWatch` catches it and gives you back an `err`.

### Which variant

| `tag` | Origin | Needs a proof | Usable today |
|---|---|---|---|
| `AliasWithAccount` | `Signed` | No | **Yes.** The everyday case |
| `AliasWithProof` | `None` | Yes | **Not on paseo yet**, see below |
| `AliasWithAccountRevised` | `Signed` | Yes | **Not on paseo yet**, same reason |

`AliasWithAccount` requires the signing account to already be bound to the alias by `People.set_alias_account`, which the mobile apps do natively. That is the only prerequisite, and there is nothing to pass: the nonce comes from the slot PAPI already filled, so the extension's copy and the body's copy cannot disagree.

**The two proof variants need a runtime paseo has not deployed yet. It is not an encoding gap.** `set_alias_account` requires the proof's context to be one the runtime allows accounts to be bound in: the score, mob or resources context.

- **Individuality up to v0.11.2**, which is what paseo-people-next runs today at `specVersion 1000032`, fixes those contexts as constants. `createRingVRFProof` mints product-scoped contexts, `blake2b256("product/<productId>/<suffix>")`, and no input equals a constant, so the chain answers `InvalidTransaction::Call` however correct your bytes are.
- **Individuality v0.12.0**, tagged but not yet deployed, derives those contexts with the *same* product-scoped construction the host already uses. On paseo, `productId: "peopl.paseo"` with `suffix: { tag: "Index", value: 0 }` yields exactly the score context, `0x99f1920e...e842`. Both sides were computed and compared: byte-identical.

So there is nothing to build and nothing needed from the host. When paseo upgrades to `specVersion 1000035` or later, regenerate the descriptors and pass that context. Track it on issue #290.

The wiring is a callback either way, so nothing in this package changes:

```ts
const signer = withAsPerson(innerSigner, {
  tag: "AliasWithProof",
  // `message` is the implication hash, computed for you. Never choose it.
  createProof: (message) =>
    signerManager
      .createRingVRFProof(
        keyHandle,
        // The score context, once the chain derives it this way.
        { productId: "peopl.paseo", suffix: { tag: "Index", value: 0 } },
        ringLocation,
        message,
      )
      .then((r) => (r.ok ? r.value : Promise.reject(r.error))),
});
```

### If you are building the extension yourself

`withAsPerson`, `withLiteAlias` and `withScoreParticipant` are the public surface for this, alongside `AsPersonInfo`, `CreateRingVRFProof`, `RingVRFProof` and `AsPersonError`. The metadata-driven pieces underneath are deliberately not exported: they are implementation details today, and widening a public surface later is easy where narrowing it is not. All three share the ordered creator body through the internal `withOriginExtension`, so a fourth would extend that rather than copy it.

Two things to know either way, because they are the traps that cost the most time here:

- **Encode from the runtime metadata, never from a hand-written type.** The deployed `AsPersonInfo` and the upstream `polkadot-sdk` one both have a variant called `AsPersonalAliasWithProof` with *different field lists* — the deployed one carries a revision index. An upstream-derived encoder emits plausible bytes with a field missing and no index mismatch to signal it.
- **PAPI wants different JavaScript for two byte fields that look alike.** A `BoundedVec<u8>` takes a `Uint8Array`; a `[u8; 32]` takes a `0x` string. Hand either the other form and it encodes *without throwing*, producing wrong bytes. A round trip through the chain's own codec catches that, but it cannot catch a wrong *length* on a fixed-size field, because PAPI validates no width on encode or decode. So the context length and the proof length are both checked explicitly, and a proof or context of the wrong size throws `AsPersonError` rather than building an extrinsic the node rejects.

## The Lite Personhood Flow (Write)

The lite sign-up puts a **lite person** into the game pallet. It is the flow dim2 uses, and it is two transactions in a fixed order, never one.

| Leg | Variant | Signed | Call | Effect |
|---|---|---|---|---|
| 1. bind | `AliasWithProof`, or `buildLiteAliasBindTx` | no, origin `None` | `PeopleLite.set_alias_account` | writes `AccountToAlias[account]` |
| 2. sign up | `AliasWithAccount` | yes | `Game.sign_up_with_account_lite_invite` | reads `AccountToAlias[account]` |

```ts
import { withLiteAlias } from "@parity/product-sdk-individuality";

const bindSigner = withLiteAlias(accounts.getProductAccountSigner(account), {
  tag: "AliasWithProof",
  createProof: (message) => mintProof(message),
});
```

> **BOTH LEGS ARE THE SAME SIGNER, DIFFERENT VARIANTS.** `withLiteAlias` fills the `PeopleLiteAuth` slot for whichever variant you pass. `AliasWithAccountRevised` is the third: it re-points an existing binding at the current ring revision.

> **ORDER IS NOT OPTIONAL.** Leg 2 reads what leg 1 wrote. Running it first answers `Custom(175)` (`NoAliasBinding`), and `AliasWithAccountRevised` answers the same, because that arm also starts from `AccountToAlias`. The fix is the bind leg, not the revised variant.

### Two ways to build the bind leg

Leg 1 has nothing to sign, so the only question is who assembles the envelope.

| Path | Assembles | Use when |
|---|---|---|
| `withLiteAlias({ tag: "AliasWithProof" })` | the host, via `createTransaction` | you want the host to own the envelope |
| `buildLiteAliasBindTx(chain, { account, createProof })` | this package, client-side | otherwise. Preferred: no dependency on per-host `createTransaction` dialects |

```ts
import { buildLiteAliasBindTx, litePeopleRing, readScoreContext } from "@parity/product-sdk-individuality";

const score = await readScoreContext(chain, { tld: "paseo" });
if (!score.ok || score.value.tag !== "ProductDerived") return; // hard stop, no host can mint

const { transaction, ring } = await buildLiteAliasBindTx(chain, {
  account,
  createProof: (message) =>
    accounts.createRingVRFProof(
      liteKeyHandle,
      { productId: score.value.productId, suffix: { tag: "Index", value: 0 } },
      litePeopleRing(genesisHash),
      message,
    ),
});
await client.submit(`0x${bytesToHex(transaction)}`);
```

> **IT RETURNS BYTES, NOT A TRANSACTION.** Submission stays with you, through any raw submit. `ring` carries the proof's coordinates for logging, nothing more.

> **SKIP THE LEG WHEN THE BINDING EXISTS.** Read `PeopleLite.AccountToAlias[account]` first. Re-binding the same alias answers `AliasAccountAlreadySet`, and the bind leg has no replay protection beyond the binding itself.

### Before you can mint the proof

Two things block the bind leg, and neither is visible from the API.

**Which context.** The chain keeps an allowlist of the contexts an account may be bound in, and for the lite extension it holds exactly two: `personhoodContext(tld, "peopleLiteAuth")` and `personhoodContext(tld, "score")`. Anything else is rejected as `InvalidTransaction::Call`. The runtime publishes the first as the `PeopleLite.auth_context` constant, but **only on previewnet**: paseo and devnet do not publish it at all, so deriving it client-side is the only route there. The `tld` is yours to supply, and there is no default.

**Who may mint it.** The host does not restrict which context you ask for: `createRingVRFProof(keyHandle, { productId, suffix }, ...)` takes the product id from you, and the host's own check is that you own the key handle. The restriction is the chain's allowlist above, and both entries are in the `peopl` namespace. So a **dim2** product cannot use a `dim2.<tld>` context here, and in practice the proof comes from the personhood product: the lite sign-up is a cross-product handoff, with peopl minting and dim2 carrying it into the sign-up. `withLiteAlias` never mints one, which is why `createProof` is yours to provide.

### Deciding and building the sign-up leg

`readLiteSignUpRequirement` answers whether leg 2 is worth submitting, and `signUpWithLiteInviteTx` builds it. The read is `readGameSignUpRequirement` plus the lite gates at one pinned block, so its blockers are the account read's eight plus nine lite arms.

```ts
import {
  readLiteSignUpRequirement,
  signUpWithLiteInviteTx,
  withLiteAlias,
} from "@parity/product-sdk-individuality";
import { submitAndWatch } from "@parity/product-sdk-tx";

const req = await readLiteSignUpRequirement(chain, {
  account,
  liteMemberKey,       // optional; without it the ring membership check is yours
  tld: "paseo",        // required on a chain that publishes no suffix
});
if (!req.ok || !req.value.canSignUp) return;

await submitAndWatch(
  signUpWithLiteInviteTx(chain, { account, identifierKey }),
  withLiteAlias(accounts.getProductAccountSigner(account), { tag: "AliasWithAccount" }),
);
```

Draw entry works exactly as it does on the account path: mint with `mintAccountAirdropVrfs` when `canEnterDraws` holds, then pass `airdrops` and `airdropsScheduled` to the builder, which applies the same count and width guards. See [Signing Up for the Game](#signing-up-for-the-game).

> **THE FREE CALL IS FOR A FIRST SIGN-UP AND AFTER AN ARCHIVE, NOTHING ELSE.** `sign_up_inner` rejects an invited sign-up whenever a `Game.Players` entry exists at all, before it looks at the registration. A finished game leaves that entry in place, so from their second game onward a lite player signs up with `signUpWithAccountTx`, which is free for them too. The read reports this as `AlreadyPlaying`, or as `AlreadyRegistered` / `UnregisteredFromGame` for a player in the running game.

> **`tld` IS REQUIRED WHERE THE CHAIN PUBLISHES NO SUFFIX.** The read resolves the score context, so it carries the same overloads as `readScoreContext`: previewnet resolves it from `Score.Suffix`, paseo publishes no suffix at all. Passing a client that cannot resolve one, without a `tld`, does not compile.

The nine lite arms, on top of every arm the account read can return:

| Tag | Means |
|---|---|
| `AliasNotBound` | Leg 1 has not run. Not a dead end: send the bind leg |
| `AliasBoundElsewhere` | The binding exists outside `Score.score_context`. Recoverable only via `PeopleLite.unset_alias_account`, which needs a proof in the old context |
| `StaleAlias` | The binding predates the ring's current revision. Re-point it with `AliasWithAccountRevised` |
| `AnotherAccountInvited` | The forever `Game.LiteInvites` pin names a different account, carried in the blocker so a UI can name the seat |
| `AlreadyPlaying` | A `Game.Players` entry exists. Use `signUpWithAccountTx` |
| `AccountIsALitePerson` | The account is itself a lite person's canonical account. A dead end for it |
| `AccountIsAStatementAccount` | The account is some alias's statement account, which `sign_up_inner` rejects before the gates above. Only that alias clears it |
| `NotLiteMember` | Only when you passed `liteMemberKey`: it is not an `Included` member of the lite ring |
| `ContextNotProductDerived` | The chain's score context is not product-derived, so no stock host can mint the proof. An environment fact |

### Lite Flow Gotchas

- **The bind leg has no replay protection beyond the binding.** Two bind transactions with overlapping `valid_at_block` windows for different accounts can replay each other indefinitely. Never keep two alive at once.
- **`AsLitePerson` is not implemented, on purpose.** That variant authenticates the canonical lite account, which stays in host custody, so no product-side signer can ever be that origin.
- **Failures throw `AsPersonError`, not a lite-specific error.** It is the write half's error class and covers both extensions.
- **A leg rejected by the extension costs no fee**, because the `PeopleLiteAuth` checks run in `validate`, before a block. A leg that *dispatches* and then fails does cost: `UseInviteButAlreadyPlaying` returns `Err` rather than `Ok(Pays::No)`, and pallet-origin-restriction only restores consumed usage for a `Pays::No` result, so the lite alias burns allowance it then waits to recover. That is why `AlreadyPlaying` is worth reading before submitting.

## Registering as a Person (Write)

The step after the score is in. `Score.register` turns a participant whose score reached `Score.PersonhoodThreshold` into a person in the *people* ring: the runtime reserves a personal id, queues the member key, and moves the participant to `Recognized(id)`.

The call is made by the **participant account**. `register` reads `Participants[Account(signer)]` and nothing else identifies the caller, so an alias is never the right identity here.

| Step | Call | What it gives you |
|---|---|---|
| 1. check | `readRegistrationEligibility(chain, { registrant })` | `participant`, `personhoodThreshold` and `readyToRegister`, all at one pinned block |
| 2. message | `registerMessage(account)` | the 50 bytes the full member key must sign |
| 3. build | `registerPersonhoodTx(chain, { memberKey, proofOfOwnership })` | `Score.register(Some((key, sig)))`, both widths checked locally |
| 4. submit | `withScoreParticipant(signer)` | fee-free dispatch from a zero-balance participant account |

```ts
import { submitAndWatch } from "@parity/product-sdk-tx";
import {
  readRegistrationEligibility,
  registerMessage,
  registerPersonhoodTx,
  withScoreParticipant,
} from "@parity/product-sdk-individuality";

const eligibility = await readRegistrationEligibility(chain, {
  registrant: { tag: "Account", accountAddress: account },
});
if (!eligibility.ok || !eligibility.value.readyToRegister) return;

// Only the personhood product's host session can produce these two.
const proofOfOwnership = await accounts
  .ringVrfSign(keyHandle, registerMessage(account))
  .then((r) => (r.ok ? r.value : Promise.reject(r.error)));

const tx = registerPersonhoodTx(chain, { memberKey, proofOfOwnership });
await submitAndWatch(tx, withScoreParticipant(accounts.getProductAccountSigner(account)));
```

> **THE MESSAGE IS A RAW CONCATENATION, NOT SCALE.** The pallet builds `account.using_encoded(|b| [b"pop register using", b].concat())`, and `AccountId32` encodes as its bare 32 bytes — so the message is 18 + 32 = 50 bytes with no length prefix, first byte `0x70`. SCALE-encoding the prefix gives 51 bytes starting `0x48`; SCALE-encoding the whole message gives 51 bytes starting `0xc8`. Both fail on chain as `InvalidProofOfOwnership`, with nothing local to read. Use `registerMessage` rather than building the bytes yourself.

> **THE PAIR IS OPAQUE, AND ONLY ONE PRODUCT CAN MINT IT.** `registerPersonhoodTx` never produces `(memberKey, proofOfOwnership)`. It takes the personhood product's own host session — `registerRingVrfKey` for the key, `ringVrfSign` for the plain (non-ring) Bandersnatch signature — and today's hosts refuse both calls to any other product. Any other product carries a pair handed to it.

### Readiness, and what it does not promise

`readyToRegister` reproduces the pallet's three guards: the participant exists, its recognition is `NotRecognized`, and `reachedPersonhood || score >= personhoodThreshold`. It is a read, not an authorization oracle — eligibility can move between the read and the transaction landing.

### Resuming a suspended person

A `Suspended` participant keeps their personal id and key, so they resume with `Score.register(None)`. `readyToRegister` is `false` for them. `readyToResume`, on the same read, says when the call passes: `reachedPersonhood || score >= personhoodThreshold` again. The suspension keeps the score, so this can hold right away.

```ts
if (eligibility.ok && eligibility.value.readyToResume) {
  await submitAndWatch(resumePersonhoodTx(chain), withScoreParticipant(signer));
}
```

> **REGISTERED OR RESUMED, A PROOF HAS TO WAIT FOR THE RING.** `Score.register` only queues the key. `readRingMembership(chain, { ring: "people", memberKey })` answers `Onboarding`, then `AwaitingRoot` once the key is filed in a ring, and `Included` once the ring's root covers it. Until `Included`, a proof under the key fails.

## Missing a Game

| Question | Call |
|---|---|
| Does the next absence suspend them? | `nextAbsenceSuspends(participant, policy)`, the rule behind `Caution` |
| What does an absence leave them with? | `afterAbsence(participant, { personhoodThreshold, policy })`, applied once per absence |
| Did the game set them aside at score zero? | `readArchivedPlayer(chain, { player })`, with `kickoutAfter`, the last block that refuses `Game.kickout` |
| How do they sit out a game they signed up for? | `unregisterTx(chain)` under `withScoreParticipant` |

> **`Game.unregister` DOES NOT EXCUSE THE GAME.** The game counts the player as absent, so it can suspend a member, and there is no second sign-up until the game ends. It pays its fee, unlike `reportTx`. Runtimes before individuality-community#254 do not have the call.

> **AN ARCHIVED PLAYER LOOKS LIKE A NEW ONE.** `Game.Players` holds no record for either. Read `readArchivedPlayer` before telling somebody they never played.

## Common Mistakes

1. **Forgetting to check `result.ok` first** — the answer is inside `result.value`, and a `result.tag` check on the outer object is always undefined.
2. **Treating `UsernameUnowned` as an error** — it is a valid answer on the ok channel.
3. **Comparing `score` to `personhoodThreshold` to decide membership** — the chain owns `reachedPersonhood`; both numbers are reported, never compared. Someone sitting exactly on the threshold is still `Candidate`.
4. **Reading `Caution.misses` as misses already taken** — it is a *projection* of what the window would hold after one more absence. `metrics.misses` is the count already taken.
5. **Assuming `window === 0` behaves like other windows** — it means no grace at all, so the next absence suspends regardless of the count. `Caution` there can carry a `misses` value *below* `allowedMisses`.
6. **Using this to gate value server-side** — see the first callout.
7. **Normalizing the username first** — it is UTF-8 encoded as-is. Pass the exact byte string the chain stores, `.dot` suffix included.
8. **Expecting `alias` to be the dotNS text** — it is the contextual People alias, or `null`. Never the username.
9. **Reading the six values at different blocks** if you roll your own read — the threshold and grace ratio are session-updated, so an unpinned batch can mix eras and look valid.
10. **Hand-building `AsPerson` and forgetting `RestrictOrigins`** — every call fails `Invalid.Call` before dispatch, and nothing in the error points at the extension you missed.
11. **Choosing the proof message yourself** — it must be the implication hash, which depends on the nonce, era and tip. `withAsPerson` passes it to your callback; anything else is a bad proof.
12. **Expecting `withAsPerson` to return a `Result`**. It returns a `CommonSignerTxCreator` and throws `AsPersonError` when the transaction is created. Wrap it in `submitAndWatch` and read the `err` channel.
13. **Returning the host's `Result` straight out of `createProof`** — the callback must resolve to the proof object itself, so unwrap it first. Resolving with a `Result`, with `undefined`, or with a partial object throws `AsPersonError` and nothing is signed.
14. **Reaching for `AliasWithProof` to bind an alias before paseo upgrades** — the chain fixes the allowed contexts as constants until `specVersion 1000035`, so it answers `Invalid.Call` however correct the bytes are.
15. **Assuming `AliasWithAccount` works for a stale ring revision** — the chain answers `Custom(172)` (`StaleAlias`), and `AliasWithAccountRevised` is the variant that fixes it. `readLiteSignUpRequirement` reads the ring root and reports it as the `StaleAlias` blocker.
16. **Hardcoding the TLD in a product id** — `peopl.testnet` and `peopl.paseo` are different 32-byte contexts, so a hardcoded `.dot` mints proofs no chain accepts. There is no default, on purpose.
17. **Calling `readScoreContext` inside a composed read** — it pins its own block when the suffix comes from storage, and Root can move that value. Use `runScoreContextRead(chain, options, snapshot)` with the block you already pinned.
18. **Running the lite sign-up before the bind leg has landed** — the chain answers `Custom(175)` (`NoAliasBinding`), and `AliasWithAccountRevised` answers it too. Send the `AliasWithProof` bind leg first.
19. **Binding in your own product's context** — the chain allowlists two contexts for the lite bind, `peopleLiteAuth` and `score`, both `peopl.<tld>`. A `dim2.<tld>` context is rejected as `InvalidTransaction::Call`, so plan for the handoff from the personhood product.
20. **Reading `PeopleLite.auth_context` off paseo or devnet** — neither publishes it. Derive it with `personhoodContext(tld, "peopleLiteAuth")`.
21. **Treating `NotProductDerived` as retryable** — it is a hard stop on the ok channel, not a transport failure. Building the proof leg anyway costs a fee and returns `Invalid.Call`.
22. **SCALE-encoding the register message** — the pallet concatenates raw bytes. Encoding the prefix starts the message `0x48`, encoding the whole message starts it `0xc8`; the correct 50 bytes start `0x70`. Both fail as `InvalidProofOfOwnership`. Use `registerMessage`.
23. **Calling `Score.register` with a key for a `Suspended` participant** — the resume arm is `register(None)` and has different guards. `readyToRegister` answers false there, and this package does not build that call.
24. **Using the free lite sign-up for a returning player** — `sign_up_inner` rejects an invited sign-up whenever a `Game.Players` entry exists, and a finished game leaves one behind. It fails as `UseInviteButAlreadyPlaying`, and because the dispatch returns `Err` rather than `Ok(Pays::No)` the lite alias burns origin-restriction allowance on it. Check the `AlreadyPlaying` blocker and fall back to `signUpWithAccountTx`.
25. **Comparing a chain-returned account to yours as a string** — one key encodes to a different SS58 string under every network prefix. `readLiteSignUpRequirement` compares the invite pin by public key; do the same with anything you read yourself.
