// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * @parity/product-sdk-individuality — read a person's standing on the
 * individuality chain, and act as that person on it.
 *
 * Two halves. The **read** half goes in both directions: for a dotNS username or
 * an account, what is that person's personhood state, as of one pinned finalized
 * block? And for an account, what usernames does it hold? The **write** half is
 * the transaction builders and three signers — `withAsPerson`, `withLiteAlias`
 * and `withScoreParticipant` — which wrap a signer so a call dispatches under a
 * person, lite-person or score-participant origin instead of an account origin.
 *
 * ```ts
 * import { getChainAPI } from "@parity/product-sdk-chain-client";
 * import { readPersonhoodState } from "@parity/product-sdk-individuality";
 *
 * const chain = await getChainAPI("paseo");
 * const result = await readPersonhoodState(chain, { username: "alice.dot" });
 * if (!result.ok) {
 *     console.error(result.error);
 * } else if (result.value.tag === "Resolved") {
 *     const { state, metrics } = result.value;
 *     console.log(state.tag, metrics.score, "of", metrics.personhoodThreshold);
 * }
 *
 * const byAccount = await readPersonhoodState(chain, { account: aliceAddress });
 * ```
 *
 * And the other direction, from an account:
 *
 * ```ts
 * import { getChainAPI } from "@parity/product-sdk-chain-client";
 * import { displayUsername, lookupUsername } from "@parity/product-sdk-individuality";
 *
 * const chain = await getChainAPI("paseo");
 * const usernames = await lookupUsername(chain, { account: rootAddress });
 * if (usernames.ok && usernames.value !== null) {
 *     console.log(displayUsername(usernames.value));
 * }
 * ```
 *
 * Failures arrive on the `err` channel as a `ProductIndividualityError`, per the
 * SDK-wide error model. A username nobody owns is not a failure: it is
 * `ok({ tag: "UsernameUnowned", ... })`.
 *
 * The derivation is exported separately from the read, so the pure state
 * machine can be used against a snapshot you already hold, with no chain client
 * and no host container.
 *
 * **Not an authorization oracle.** This is a client-side read in a client-side
 * library, and a backend that trusts "the SDK said `Member`" is trivially
 * spoofed. Anything that gates value must verify on chain itself.
 *
 * The write half needs no chain client and no submitter of its own. It returns a
 * PAPI 3 transaction creator, so it composes with `@parity/product-sdk-tx`:
 *
 * ```ts
 * import { submitAndWatch } from "@parity/product-sdk-tx";
 * import { withAsPerson } from "@parity/product-sdk-individuality";
 *
 * const signer = withAsPerson(accounts.getProductAccountSigner(account), {
 *     tag: "AliasWithAccount",
 * });
 * await submitAndWatch(
 *     api.tx.Game.sign_up_with_alias({ identifier_key, statement_account, sig }),
 *     signer,
 * );
 * ```
 *
 * The origin works, the call does not: `sig`, the statement-account proof, is a
 * bare `blake2_256` hash and the host's `signRaw` always `<Bytes>`-wraps it.
 * `signup-types.ts` has the sign-up blockers.
 */

// The seven-state union, its wrappers, and the pinned-block coordinates.
export type {
    AbsenceGracePolicy,
    BlockAt,
    BlockSnapshot,
    FinalizedSnapshot,
    PersonhoodInputs,
    PersonhoodMetrics,
    PersonhoodParticipant,
    PersonhoodResult,
    PersonhoodState,
} from "./types.js";

// The pure derivation, for a snapshot the caller already holds. `missesInWindow`
// comes with it, or a caller reproducing `metrics.misses` reaches for the
// projected count the grace policy uses instead. `afterAbsence` steps a participant
// one missed game ahead, for what the next one costs.
export {
    afterAbsence,
    derivePersonhoodState,
    missesInWindow,
    nextAbsenceSuspends,
} from "./derive.js";

// Raw storage values to domain shapes, for callers doing their own reads.
export { decodeAbsenceGracePolicy, toPersonhoodParticipant } from "./decode.js";
export type { RawParticipant, RawRecognition, RawStreak } from "./decode.js";

// The pinned batched read.
export { readPersonhoodState } from "./read.js";
export type { IndividualityChain, RawAccountAlias, ReadPersonhoodStateOptions } from "./read.js";

// The account to username direction, over `Resources.Consumers`. A lite name is
// always present; a full one appears once the person claimed a bare name, which
// is also exactly when they stop being eligible to claim.
export {
    canClaimFullUsername,
    decodeConsumerInfo,
    displayUsername,
    lookupUsername,
    usernameBase,
} from "./username.js";
export type {
    ConsumersChain,
    ConsumerUsernames,
    LookupUsernameOptions,
    RawConsumerInfo,
    UsernameCredibility,
} from "./username.js";

// The prize-draw half: derive a draw's event id, then read the draw at one
// pinned block. Two pallets schedule draws through the same `Airdrop` mechanism,
// so the reads are keyed by event id and know nothing about which one did.
export type {
    AirdropAssetId,
    AirdropDraw,
    AirdropEvent,
    AirdropOutcome,
    AirdropPhase,
    AirdropPrize,
    AirdropRegistrant,
    AirdropStatusTag,
} from "./airdrop-types.js";

// Event ids, both directions, all pure. Prefer
// `readGameAirdropEventIds` over the pinned base: the chain exposes `Game`'s base
// as a constant, and a hardcoded copy would derive ids for draws that do not
// exist if it ever moved. `PeopleAirdrops`' base is not exposed, so that one is
// pinned here and guarded by vectors.
export {
    GAME_AIRDROP_EVENT_ID_BASE,
    MAX_GAME_AIRDROPS,
    PEOPLE_AIRDROPS_EVENT_ID_BASE,
    gameAirdropEventId,
    gameAirdropEventIds,
    parsePeopleAirdropsEventId,
    peopleAirdropsEventId,
} from "./airdrop-ids.js";

// Raw `Airdrop` storage values to domain shapes, for callers doing their own
// reads. `airdropPhase` is the `Status`-to-UI-phase collapse on its own.
export {
    airdropPhase,
    statusTag,
    toAirdropEvent,
    toRawRegistrationEntry,
} from "./airdrop-decode.js";
export type {
    RawActiveEvent,
    RawAirdropEventInfo,
    RawAirdropPrize,
    RawAirdropStatus,
    RawRegistrationEntry,
} from "./airdrop-decode.js";

// The pinned draw read. `readDrawRegistration` is the prefix scan that answers
// "am I in this draw" before it runs — separate because its cost grows with the
// draw's participant count, where everything else here is a point read.
export {
    readAirdropDraw,
    readDrawRegistration,
    readGameAirdropEventIds,
} from "./airdrop-read.js";
export type {
    AirdropChain,
    DrawRegistration,
    ReadAirdropDrawOptions,
    ReadGameAirdropEventIdsOptions,
} from "./airdrop-read.js";

// `PeopleAirdrops`, the recurring draws a person enters under their airdrop
// alias: where an account stands in every draw, which origin a registration
// needs, and the register calls chunked to the runtime's batch limit.
export {
    FALLBACK_PEOPLE_AIRDROPS_REGISTER_BATCH,
    derivePeopleAirdropsSlot,
    peopleAirdropsRegisterCalls,
    readPeopleAirdropsSigning,
    readPeopleAirdropsStanding,
} from "./people-airdrops.js";
export type {
    PeopleAirdropEntry,
    PeopleAirdropsAlias,
    PeopleAirdropsBinding,
    PeopleAirdropsChain,
    PeopleAirdropsRegisterCall,
    PeopleAirdropsRegisterChain,
    PeopleAirdropsSigning,
    PeopleAirdropsStanding,
    RawPeopleAccountAlias,
    ReadPeopleAirdropsOptions,
} from "./people-airdrops.js";

// The composed read behind `getDailyPrizeStatus`: a game's draws and this
// identity's outcome in each, all at one pinned block. A caller cannot assemble
// this from the two reads above without pinning two blocks.
export { readPrizeStatus } from "./prize-status.js";
export type {
    CapturedGame,
    PrizeStatus,
    PrizeStatusChain,
    ReadPrizeStatusOptions,
} from "./prize-status.js";

// The game half: what game is running, what phase it is in, and what is
// scheduled next. Between games is a success value, not an empty result.
export type {
    CurrentGame,
    CurrentGameResult,
    GamePhase,
    GamePhaseDurations,
    GameScheduledAirdrop,
    GameSchedulePreview,
    GameTimeline,
    PlayerRegistration,
} from "./game-types.js";

// Raw `Game` storage values to domain shapes, plus the phase-boundary
// arithmetic. `gameTimeline` mirrors the runtime's own `GameTimes` trait and is
// only correct for a game that does not exist yet — a created game stores its
// boundaries, and re-deriving them contradicts storage once the durations move.
export {
    gameTimeline,
    toCurrentGame,
    toGamePhaseDurations,
    toGameSchedulePreview,
} from "./game-decode.js";
export type {
    RawGameAirdrop,
    RawGameInfo,
    RawGameSchedule,
    RawGameState,
    RawPhaseDurations,
} from "./game-decode.js";

// The pinned current-game read. `players` asks about registration in the same
// read; it needs the raw client, which `GamePlayersChain` adds on top.
export { readCurrentGame } from "./game-read.js";
export type { GameChain, ReadCurrentGameOptions } from "./game-read.js";
export type { PlayerKey } from "./player-key.js";

// `Game.Players` changed shape across People runtimes, so it is read through the
// raw client's unsafe API and decoded from either shape.
export { toPlayerRegistrationState } from "./players.js";
export type {
    GamePlayersChain,
    PlayerRegistrationState,
    PlayersEntry,
    RawPlayer,
    UnsafeApiClient,
} from "./players.js";

// `Score.Participants` changed shape across People runtimes too, and is read the same
// way. `toPersonhoodParticipant` decodes either shape.
export type { ParticipantsEntry, ScoreParticipantsChain } from "./participants.js";

// `Game.PlayDepositAmount` is gone from People runtimes built from
// individuality-community#284 on, so the sign-up funds read it through the raw client's
// unsafe API and report no deposit where the runtime has none.
export type { PlayDepositChain, PlayDepositEntry } from "./play-deposit.js";

// Best-block subscriptions over the same decoders as the pinned reads, for a UI that
// follows the game live. Each returns its stop function and reports errors to `onError`.
export { watchCurrentGame, watchParticipant, watchPlayer } from "./watch.js";
export type {
    CurrentGameWatchChain,
    ParticipantWatchChain,
    PlayerRecord,
    PlayerWatchChain,
    WatchAt,
    WatchedBlock,
    WatchedValue,
    WatchErrorHandler,
    WatchPlayerOptions,
} from "./watch.js";

// The roster of the running game. It exists from the end of the shuffle until
// `PlayerProcess` drains it, which is exactly when `CurrentGame.playerCount` is set.
export {
    groupSeats,
    numberOfGroups,
    readCommunicationIdentifier,
    readCreditCandidates,
    readGroupMembers,
    readPlayerIndices,
} from "./roster.js";
export type {
    CommunicationIdentifierResult,
    CreditCandidate,
    CreditCandidatesChain,
    CreditCandidatesResult,
    GroupMember,
    GroupMembersResult,
    GroupSeat,
    PlayerIndicesResult,
    ReadCommunicationIdentifierOptions,
    ReadCreditCandidatesOptions,
    ReadGroupMembersOptions,
    ReadPlayerIndicesOptions,
    RosterChain,
} from "./roster.js";

// For callers holding their own PAPI client: build the chain shape without
// `@parity/product-sdk-chain-client`.
export { fromPapi } from "./chain.js";
export type { BlockSource, FinalizedBlockSource, PapiIndividualityChain } from "./chain.js";

// Signing up for the game, and entering its prize draws in the same call. The
// requirement read comes first because the event ids depend on the game index and
// the draw count together, and the entry count must match `airdrops_scheduled`
// exactly. Both variants are buildable since People runtime 3004000: the
// `Alias` one is a People-ring proof per draw in the product context
// `product/<product_name>.<tld>/<event_id>`, which is what a host mints for
// `{ productId, suffix: Raw(eventId) }`. `signup-types.ts` has the detail.
export type {
    AccountVrfSignature,
    AirdropVrfVariant,
    GameSignUpRequirement,
    LiteSignUpBlocker,
    LiteSignUpRequirement,
    SignUpBlocker,
} from "./signup-types.js";
export {
    airdropVrfDomain,
    airdropVrfTranscript,
    AIRDROP_VRF_TRANSCRIPT_LABEL,
} from "./signup-vrf.js";
export type { VrfTranscript, VrfTranscriptItem } from "./signup-vrf.js";
export {
    mintAccountAirdropVrfs,
    mintAliasAirdropVrfs,
    readGameSignUpRequirement,
    readSignUpFunds,
    signUpWithAccountTx,
} from "./signup.js";
export type {
    AirdropVrfSigner,
    AliasAirdropProofSigner,
    AliasAirdropVrfs,
    AliasDrawProofContext,
    FeeEstimable,
    MintAccountAirdropVrfsOptions,
    MintAliasAirdropVrfsOptions,
    ReadGameSignUpRequirementOptions,
    ReadSignUpFundsOptions,
    SignUpChain,
    SignUpFunds,
    SignUpFundsChain,
    SignUpWithAccountOptions,
} from "./signup.js";

// Claiming a prize. `claim_airdrop` has six gates and only two are about
// personhood, so the predicate is exported separately from the read that feeds
// it. Submission stays with `@parity/product-sdk-tx`: `claimPrizeTx` returns the
// unsigned call. `confirmClaim` re-reads whether a claim landed, which is how the
// flow survives a reload — a successful claim removes the `Winners` row.
export type {
    ClaimBlocker,
    ClaimEligibility,
    ClaimEligibilityResult,
    ClaimOutcome,
    ClaimWindow,
} from "./claim-types.js";
export { deriveClaimEligibility } from "./claim-derive.js";
export type { ClaimInputs } from "./claim-derive.js";
export { claimPrizeTx, confirmClaim, readClaimEligibility } from "./claim.js";
export type {
    ClaimChain,
    ClaimTarget,
    ConfirmClaimOptions,
    ReadClaimEligibilityOptions,
} from "./claim.js";

// Reporting on a finished game, sitting out one, and leaving the game. Unsigned, like
// `claimPrizeTx`. All take the score participant origin, so wrap the signer in
// `withScoreParticipant`.
export { offboardTx, reportTx, unregisterTx } from "./report.js";
export type {
    RawReportVote,
    ReportChain,
    ReportOptions,
    ReportVote,
    UnregisterChain,
} from "./report.js";

// The players the game set aside at score zero, whom `Game.Players` no longer holds,
// and the block from which anyone can remove them.
export { readArchivedPlayer } from "./archived-player.js";
export type {
    ArchivedPlayer,
    ArchivedPlayerResult,
    ArchivedPlayersChain,
    RawArchivedPlayer,
    ReadArchivedPlayerOptions,
} from "./archived-player.js";

// The hash of one NFT claim credit, derived offline. Reading the claims the chain has
// awarded belongs to `@parity/product-sdk-nfts`, which carries the proof a mint needs.
export { creditHash } from "./credits.js";

// Proof contexts, derived offline. Everything a host signs under is
// `blake2b-256("product/" ++ productId ++ "/" ++ suffix)`, so a product can
// predict the context a host will use and compare it against what the chain
// wants. The personhood product's own contexts are enumerated because two of
// the five never reach metadata. Product ids are always full dotNS ids — the
// TLD belongs to the network, and no default is offered on purpose.
export {
    PERSONHOOD_CONTEXT_INDEX,
    PERSONHOOD_PRODUCT_NAME,
    contextSuffixBytes,
    personhoodContext,
    productContext,
} from "./contexts.js";
export type { ContextSuffix, PersonhoodContextName } from "./contexts.js";

// Where the two personhood rings live, and the one context read: a lite proof
// must be minted in `Score.score_context`, and `readScoreContext` checks that
// constant is the product derivation of `peopl.<network suffix>/Index(0)` — the
// only kind of context a stock host can mint. A runtime publishing a literal
// answers `NotProductDerived` on the ok channel, and every proof-building flow
// must treat that as a hard stop.
//
// The suffix contracts are separate rather than one interface with optional
// members, because an optional member constrains nothing structurally and the
// umbrella guard would stop telling the environments apart.
export {
    litePeopleRing,
    peopleRing,
    readScoreContext,
    ringCollectionId,
    runScoreContextRead,
} from "./rings.js";
export type {
    LegacySuffixChain,
    NetworkSuffixChain,
    ReadScoreContextOptions,
    RingLocation,
    ScoreContext,
    ScoreContextChain,
} from "./rings.js";

// Where a member key stands with one of those rings, and whether its root covers the
// key yet: until it does, a proof under the key fails.
export { readRingMembership } from "./ring-membership.js";
export type {
    RawRingKeysStatus,
    RawRingPosition,
    ReadRingMembershipOptions,
    RingMembership,
    RingMembershipChain,
    RingMembershipResult,
} from "./ring-membership.js";

// The write half: wrap a signer so the call runs under a person origin. Returns
// a PAPI 3 transaction creator, so submission stays with `@parity/product-sdk-tx`.
export { withAsPerson } from "./as-person-signer.js";
export type { AsPersonInfo, CreateRingVRFProof, RingVRFProof } from "./as-person-signer.js";

// Its lite-personhood sibling: wrap a signer so the call runs under a lite-person
// origin via the PeopleLiteAuth extension. Serves the sign-up leg, and the bind
// leg when the host should assemble the envelope; `buildLiteAliasBindTx` below
// does that leg client-side.
export { withLiteAlias } from "./as-lite-alias-signer.js";
export type { LiteAliasInfo } from "./as-lite-alias-signer.js";

// The bind leg encoded client-side: an unsigned V5 general extrinsic for
// `PeopleLite.set_alias_account`. Preferred over the host-assembled
// `withLiteAlias(AliasWithProof)` above; the module doc says why.
export { buildLiteAliasBindTx } from "./bind-lite-alias.js";
export type {
    BuildLiteAliasBindTxOptions,
    EncodedCallSource,
    LiteAliasBindChain,
    LiteAliasBindTx,
} from "./bind-lite-alias.js";

// The lite sign-up itself: the account requirement read plus the lite gates
// (binding and its ring revision, invite pin, ring membership, player and
// statement-account state, context derivability) at one pinned block, and the
// free `Game.sign_up_with_account_lite_invite` builder. The
// bind leg stays with `withLiteAlias(AliasWithProof)` over
// `PeopleLite.set_alias_account`; this pair covers everything after it.
export { readLiteSignUpRequirement, signUpWithLiteInviteTx } from "./signup-lite.js";
export type {
    LiteSignUpChain,
    RawLiteAliasBinding,
    RawLiteRingMembership,
    ReadLiteSignUpRequirementOptions,
    SignUpWithLiteInviteOptions,
} from "./signup-lite.js";

// Full-personhood registration: the byte-exact proof-of-ownership message, the
// Score.register builder, and the readiness read. The (memberKey,
// proofOfOwnership) pair is caller-supplied and opaque — only the personhood
// product's own host session can mint it, so the builder never tries. A suspended
// person needs neither: `resumePersonhoodTx` restores the one they had.
export {
    readRegistrationEligibility,
    readyToRegister,
    readyToResume,
    REGISTER_MESSAGE_PREFIX,
    registerMessage,
    registerPersonhoodTx,
    resumePersonhoodTx,
} from "./register.js";
export type {
    ReadRegistrationEligibilityOptions,
    RegisterChain,
    RegisterPersonhoodOptions,
    RegistrationEligibility,
    RegistrationEligibilityChain,
} from "./register.js";

// The third origin signer: wrap a signer so the call runs as the score
// participant via the ScoreAsParticipant extension — fee-free Score.register
// and the participant arm of Game.report, from a 0-balance account.
export { withScoreParticipant } from "./as-score-participant-signer.js";

// Registering for the game in one call, from any product: the game account every
// product names, the seat (which route, and whether it can go now, by the chain's
// clock), the lite bind, and the sign-up with its draw entries. Every failure is a
// `GameRegistrationError` naming its step and whether a retry can help, and every
// outcome carries a report for telemetry. The host side comes in as capabilities;
// `@parity/product-sdk-individuality/host` builds them from a host and `tx`.
export { GAME_ACCOUNT_INDEX, GAME_PRODUCT_NAME, gameProductId } from "./game-account.js";
export { DEFAULT_FEE_HEADROOM, deriveSeat, readGameSeat, seatRequired } from "./seat.js";
export type {
    GameSeat,
    GameSeatChain,
    ReadGameSeatOptions,
    Seat,
    SeatFacts,
    SeatPath,
    SeatRoute,
    TimestampChain,
} from "./seat.js";
export { bindGameSeat, holdsLiteKey } from "./bind-game-seat.js";
export type { BindGameSeatOptions } from "./bind-game-seat.js";
export {
    GAME_REGISTRATION_RETRY_MS,
    GameRegistrationError,
    GameSeatBindError,
    registrationRetryDelay,
} from "./register-game-errors.js";
export type { GameRegistrationCode, GameRegistrationOwnCode } from "./register-game-errors.js";
export { registerForGame } from "./register-game.js";
export type {
    DrawWaitOptions,
    RegisterForGameOptions,
    RegisterForGameOutcome,
} from "./register-game.js";
export type {
    BindGameSeatOutcome,
    DrawOutcome,
    DrawSkipKind,
    GameAccount,
    GameRegistrationCapabilities,
    GameRegistrationChain,
    GameRegistrationReport,
    GameRegistrationStage,
    GameRegistrationStep,
    GameSeatBindChain,
    GameSeatBindRefusal,
    PersonhoodKey,
    PersonhoodProofContext,
    PersonhoodProver,
    PersonhoodRing,
    RawSubmitChain,
    SignUpSubmitOptions,
    SignUpSubmitResult,
    SignUpTransaction,
    SubmitSignUp,
    TxWatch,
    TxWatchEvent,
} from "./register-game-types.js";

// The metadata-driven pieces underneath stay internal on purpose, even though
// `withLiteAlias` proves they generalise: widening a surface later never breaks
// anyone, narrowing one after it ships does. Export them when something outside
// this package reaches for them.

// Errors. `UsernameUnowned` is not one of them — it travels on the success
// channel as a `PersonhoodResult`. `AsPersonError` is the write half's, and
// unlike the others it is thrown rather than returned, because it happens inside
// a PAPI 3 `TxCreator` where there is no `Result` channel.
export {
    AsPersonError,
    IndividualityChainEntryError,
    IndividualityDecodeError,
    ProductIndividualityError,
} from "./errors.js";
export type { PeopleChainIdentity } from "./errors.js";
