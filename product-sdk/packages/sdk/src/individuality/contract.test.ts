// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Compile-time guard for the chain contract in `@parity/product-sdk-individuality`.
 *
 * That package types its chain parameter structurally, listing the storage
 * entries it needs rather than naming a descriptor. That keeps it free of a
 * chain-client dependency and lets its tests use a plain double, at the cost that
 * the contract can drift from the real chain silently, since the double satisfies
 * it by construction.
 *
 * This file closes that gap: if a descriptor regeneration changes a key or a
 * value type, `pnpm typecheck` fails here. It guards both of that package's
 * chain contracts, `IndividualityChain` for the personhood batch and
 * `ConsumersChain` for the account to username read.
 *
 * **It checks the built `dist`, not the sibling's `src`.** The contracts resolve
 * through `@parity/product-sdk-individuality`'s `types` field, so editing a
 * contract and running this typecheck without rebuilding that package asserts
 * against the previous build. Run `pnpm -r build` first, or the guard silently
 * checks stale types. Verified 2026-08-19 by mutating a contract and watching
 * the typecheck pass until the sibling was rebuilt.
 *
 * **It lives in the umbrella package deliberately.** Inside the individuality
 * package the same assertion is vacuous, passing even against a contract that
 * demands a pallet the chain does not have, because the descriptor types do not
 * fully resolve through that package's dependency graph. Here, where both
 * `chain-client` and the individuality package are direct dependencies, it
 * correctly rejects a bogus contract. The negative controls below guard that
 * property: if `IndividualityChain` ever stopped constraining,
 * `RejectsClientWithoutScore` would become `false` and this file would fail to
 * typecheck.
 */
import type { AnyPresetClient, getChainAPI } from "@parity/product-sdk-chain-client";
import type {
    RingLocation as HostRingLocation,
    RingVRFProof as HostRingVRFProof,
    VrfSignature as HostVrfSignature,
    VrfTranscriptItem as HostVrfTranscriptItem,
} from "@parity/product-sdk-host";
import type {
    AirdropChain,
    ArchivedPlayersChain,
    ClaimChain,
    ConsumersChain,
    CreditCandidatesChain,
    CurrentGameWatchChain,
    FeeEstimable,
    GameChain,
    GamePlayersChain,
    GameRegistrationChain,
    GameSeatBindChain,
    GameSeatChain,
    IndividualityChain,
    LegacySuffixChain,
    LiteAliasBindChain,
    LiteSignUpChain,
    PeopleAirdropsChain,
    PeopleAirdropsRegisterChain,
    NetworkSuffixChain,
    PapiIndividualityChain,
    ParticipantsEntry as SdkParticipantsEntry,
    PlayDepositEntry as SdkPlayDepositEntry,
    ParticipantWatchChain,
    PlayerWatchChain,
    PlayersEntry as SdkPlayersEntry,
    PrizeStatusChain,
    RegisterChain,
    RegistrationEligibilityChain,
    ReportChain,
    RingLocation as SdkRingLocation,
    RingMembershipChain,
    RosterChain,
    ScoreContextChain,
    SignUpChain,
    SignUpFundsChain,
    UnregisterChain,
    AccountVrfSignature,
    VrfTranscriptItem as IndividualityVrfTranscriptItem,
    RingVRFProof as AsPersonRingVRFProof,
} from "@parity/product-sdk-individuality";
import { expect, test } from "vitest";
import type { WithoutPallets } from "../contract-harness.js";

// The false branch must be `false`, not `never`. `never` is assignable to
// `true`, so a `never` branch would make the assertion unfalsifiable.
type Assert<T extends true> = T;

type PaseoClient = Awaited<ReturnType<typeof getChainAPI<"paseo">>>;
type DevnetClient = Awaited<ReturnType<typeof getChainAPI<"devnet">>>;
// Previewnet runs a Paseo runtime kept a step ahead of paseo-next-v2, so it
// satisfies every individuality contract paseo does, including the game
// surface. These assertions are a compile-time guard on the
// re-added descriptor. The only shape drift is `PeopleLite.LitePeople`'s method
// enum gaining a `Fee` variant, which the contracts type as `unknown` and absorb.
type PreviewnetClient = Awaited<ReturnType<typeof getChainAPI<"previewnet">>>;

// These aliases are the test. Each fails to typecheck if its condition
// breaks, so they need no export and no runtime reference.
type PaseoSatisfiesContract = Assert<PaseoClient extends IndividualityChain ? true : false>;
type DevnetSatisfiesContract = Assert<DevnetClient extends IndividualityChain ? true : false>;
type PreviewnetSatisfiesContract = Assert<
    PreviewnetClient extends IndividualityChain ? true : false
>;

// `ConsumersChain` needs this more than the batch contract does: its value shape
// was derived from the pallet and the codegen rather than read off the emitted
// descriptor, so these two lines are what make that derivation a checked fact.
type PaseoSatisfiesConsumers = Assert<PaseoClient extends ConsumersChain ? true : false>;
type DevnetSatisfiesConsumers = Assert<DevnetClient extends ConsumersChain ? true : false>;
type PreviewnetSatisfiesConsumers = Assert<PreviewnetClient extends ConsumersChain ? true : false>;

// Separate from the personhood contract: reading draws needs neither `Resources`
// nor `PeopleLite`. Every chain satisfies it, which is weaker than it looks: an
// event-id base of the wrong length would pass too, because `SizedHex<N>` erases
// `N`, so only the length check in `airdrop-ids.ts` catches that.
type PaseoSatisfiesAirdropContract = Assert<PaseoClient extends AirdropChain ? true : false>;
type DevnetSatisfiesAirdropContract = Assert<DevnetClient extends AirdropChain ? true : false>;
type PreviewnetSatisfiesAirdropContract = Assert<
    PreviewnetClient extends AirdropChain ? true : false
>;

// `PeopleAirdrops` — the recurring draws entered under an airdrop alias. The
// chain contracts were written from the pallet's storage and calls, so these are
// what tie them to the emitted descriptors.
type PaseoSatisfiesPeopleAirdrops = Assert<PaseoClient extends PeopleAirdropsChain ? true : false>;
type PreviewnetSatisfiesPeopleAirdrops = Assert<
    PreviewnetClient extends PeopleAirdropsChain ? true : false
>;
type PaseoSatisfiesPeopleAirdropsRegister = Assert<
    PaseoClient extends PeopleAirdropsRegisterChain<unknown> ? true : false
>;
type PreviewnetSatisfiesPeopleAirdropsRegister = Assert<
    PreviewnetClient extends PeopleAirdropsRegisterChain<unknown> ? true : false
>;

// Same again for the current-game contract, which shares no entry with either of
// the other two. A paseo client without Game is the negative control below.
type PaseoSatisfiesGameContract = Assert<PaseoClient extends GameChain ? true : false>;
type PreviewnetSatisfiesGameContract = Assert<PreviewnetClient extends GameChain ? true : false>;
type DevnetHasTheGameContract = Assert<DevnetClient extends GameChain ? true : false>;

// `GamePlayersChain` is the opt-in half of the game read (`players`), typed
// separately so a caller who never asks about a player keeps the narrower
// contract. It reads through the raw client, which both chain shapes carry.
type PaseoSatisfiesPlayersContract = Assert<PaseoClient extends GamePlayersChain ? true : false>;
type PreviewnetSatisfiesPlayersContract = Assert<
    PreviewnetClient extends GamePlayersChain ? true : false
>;

// `fromPapi` hands a caller's own typed API to the reads; it must land exactly
// where the chain-client shape puts it, or every contract above would be
// satisfied by `getChainAPI` and none by a self-connected product.
type FromPapiSatisfiesContracts = Assert<
    PapiIndividualityChain<
        PaseoClient["individuality"],
        PaseoClient["raw"]["individuality"]
    > extends IndividualityChain &
        AirdropChain &
        GameChain &
        GamePlayersChain &
        ScoreContextChain &
        SignUpChain &
        LiteSignUpChain &
        CreditCandidatesChain &
        WatchChains
        ? true
        : false
>;
// A bare block source lacks the unsafe API the player and participant reads use.
type BlockSourceFailsPlayersContract = Assert<
    PapiIndividualityChain<PaseoClient["individuality"]> extends GamePlayersChain ? false : true
>;
type BlockSourceFailsParticipantsContract = Assert<
    PapiIndividualityChain<PaseoClient["individuality"]> extends IndividualityChain ? false : true
>;

// Storage is the only way either chain resolves a suffix since the re-pin, so the
// bring-your-own-client path needs it asserted too.
type FromPapiSatisfiesTheSuffixStorage = Assert<
    PapiIndividualityChain<
        PaseoClient["individuality"],
        PaseoClient["raw"]["individuality"]
    > extends NetworkSuffixChain
        ? true
        : false
>;

type PaseoSatisfiesScoreContext = Assert<PaseoClient extends ScoreContextChain ? true : false>;
type DevnetSatisfiesScoreContext = Assert<DevnetClient extends ScoreContextChain ? true : false>;
type PreviewnetSatisfiesScoreContext = Assert<
    PreviewnetClient extends ScoreContextChain ? true : false
>;

// The suffix moved from a constant to storage upstream, and every network reads
// it from storage now.
type PreviewnetHasSuffixStorage = Assert<
    PreviewnetClient extends NetworkSuffixChain ? true : false
>;
type PaseoHasSuffixStorage = Assert<PaseoClient extends NetworkSuffixChain ? true : false>;
type DevnetHasSuffixStorage = Assert<DevnetClient extends NetworkSuffixChain ? true : false>;

// The two are declared separately, so a rename on either side would go
// unnoticed anywhere but here.
type LocalRingLocationFitsHost = Assert<SdkRingLocation extends HostRingLocation ? true : false>;
type HostRingLocationFitsLocal = Assert<HostRingLocation extends SdkRingLocation ? true : false>;

// A client with no People chain at all, kept type-only so it emits no runtime
// code: the negative control for the contracts that have no pallet-less check
// further down.
type ClientWithoutIndividuality = {
    assetHub: unknown;
    raw: { assetHub: unknown };
    destroy(): void;
};
type RejectsBogusPlayersClient = Assert<
    ClientWithoutIndividuality extends GamePlayersChain ? false : true
>;

// `Game.Game` being optional is what makes "between games" representable at all,
// and `GameIndex` / `GameSchedules` being `ValueQuery` is what lets the read treat
// them as always answering. The structural contract pins the latter two by typing
// them non-optional; this pins the first, which no assignability check would
// catch — a suddenly-required `Game` would still satisfy an optional contract.
type GameStorage = PaseoClient["individuality"]["query"]["Game"];
type GameValue = Awaited<ReturnType<GameStorage["Game"]["getValue"]>>;
type GameIsOptional = Assert<undefined extends GameValue ? true : false>;
// Negative control: `GameIndex` is `ValueQuery`, so it must *not* admit undefined.
type GameIndexValue = Awaited<ReturnType<GameStorage["GameIndex"]["getValue"]>>;
type GameIndexIsNotOptional = Assert<undefined extends GameIndexValue ? false : true>;

// The event id is derived from a runtime constant rather than a storage entry, so
// the constant has to exist and still be a plain string. Its *width* cannot be
// asserted here: PAPI's `SizedHex<N>` is `string & { __hexString?: N | unknown }`,
// and the `| unknown` collapses every width to the same type, so `SizedHex<32>`
// and `SizedHex<27>` are mutually assignable and any such assertion would pass
// vacuously. The 27-byte expectation is enforced at runtime instead, by the
// length check in `airdrop-ids.ts` and the pinned vectors beside it.
type GameConstants = PaseoClient["individuality"]["constants"]["Game"];
type EventIdBaseExists = Assert<"airdrop_event_id_base" extends keyof GameConstants ? true : false>;
type AirdropEventIdBase = Awaited<ReturnType<GameConstants["airdrop_event_id_base"]>>;
type EventIdBaseIsAString = Assert<AirdropEventIdBase extends string ? true : false>;

// The composed prize-status read spans both pallets, so it is the intersection
// that has to be satisfied. It inherits `GameChain`, so a paseo client without Game is
// its negative control below.
type PaseoSatisfiesPrizeStatusContract = Assert<
    PaseoClient extends PrizeStatusChain ? true : false
>;
type PreviewnetSatisfiesPrizeStatusContract = Assert<
    PreviewnetClient extends PrizeStatusChain ? true : false
>;
type DevnetHasThePrizeStatusContract = Assert<DevnetClient extends PrizeStatusChain ? true : false>;

// `Registrations` is keyed by the entropy slot with the entry as its *value*, so
// `readDrawRegistration` can only work by scanning the event's prefix. Pinning the
// arity here is what would catch a descriptor regeneration that added a reverse
// index and made the scan unnecessary.
type RegistrationsEntries = Awaited<
    ReturnType<PaseoClient["individuality"]["query"]["Airdrop"]["Registrations"]["getEntries"]>
>;
type RegistrationsKeyIsEventIdAndSlot = Assert<
    RegistrationsEntries[number]["keyArgs"] extends [unknown, unknown] ? true : false
>;

// `Winners` is a double map keyed by the registration entry, which is what makes
// "did I win" a point lookup instead of a scan of every winner. If a descriptor
// regeneration ever collapsed it to a single key, the read layer would silently
// need rewriting, so the arity is pinned.
type WinnersKey = Parameters<
    PaseoClient["individuality"]["query"]["Airdrop"]["Winners"]["getValue"]
>;
type WinnersTakesTwoKeys = Assert<
    WinnersKey extends [unknown, unknown, ...unknown[]] ? true : false
>;

type RejectsBogusConsumersClient = Assert<
    ClientWithoutIndividuality extends ConsumersChain ? false : true
>;

// The write half declares its own `RingVRFProof` rather than importing the
// host's, for the same reason `IndividualityChain` is structural: it keeps the
// individuality package free of a dependency on `@parity/product-sdk-host`. The
// cost is that a field rename on the host side would go unnoticed there, since
// nothing in that package resolves the host type. Here both are direct
// dependencies, so this is where the two can be tied together.
type HostProofSatisfiesLocal = Assert<HostRingVRFProof extends AsPersonRingVRFProof ? true : false>;

// Negative control for the same assertion. If `AsPersonRingVRFProof` ever
// stopped constraining, this flips to `false` and the file fails to typecheck.
type ProofWithoutRingIndex = {
    proof: Uint8Array;
    contextualAlias: { context: Uint8Array; alias: Uint8Array };
    ringRevision: number;
};
type RejectsProofMissingRingIndex = Assert<
    ProofWithoutRingIndex extends AsPersonRingVRFProof ? false : true
>;

// `AliasWithProof` is only ever accepted for `People.set_alias_account`, so the
// call has to exist on the real chain with the two arguments the extension's
// validation reads. A descriptor regeneration that renames either fails here.
type PeopleTx = PaseoClient["individuality"]["tx"]["People"];
type SetAliasAccountExists = Assert<"set_alias_account" extends keyof PeopleTx ? true : false>;
type SetAliasAccountArgs = Parameters<PeopleTx["set_alias_account"]>[0];
type SetAliasAccountTakesAccountAndValidAt = Assert<
    "account" extends keyof SetAliasAccountArgs
        ? "call_valid_at" extends keyof SetAliasAccountArgs
            ? true
            : false
        : false
>;

// The JSDoc examples in the individuality package submit
// `Game.sign_up_with_alias` under a person origin. A person origin supplies only
// the origin, never the call arguments, so those snippets go stale the moment
// this call's parameters change — and nothing else in the repo compiles them.
type GameTx = PaseoClient["individuality"]["tx"]["Game"];
type SignUpWithAliasExists = Assert<"sign_up_with_alias" extends keyof GameTx ? true : false>;
type SignUpWithAliasArgs = Parameters<GameTx["sign_up_with_alias"]>[0];
type SignUpWithAliasTakesTheDocumentedArgs = Assert<
    "identifier_key" extends keyof SignUpWithAliasArgs
        ? "statement_account" extends keyof SignUpWithAliasArgs
            ? "sig" extends keyof SignUpWithAliasArgs
                ? true
                : false
            : false
        : false
>;

// Negative control for the assertion above. The `extends keyof` chain would pass
// vacuously if `SignUpWithAliasArgs` ever resolved to something permissive such
// as `any`, so this pins a shape that is missing `sig` and requires it to fail.
type SignUpArgsWithoutSig = Pick<SignUpWithAliasArgs, "identifier_key" | "statement_account">;
type RejectsSignUpArgsMissingSig = Assert<"sig" extends keyof SignUpArgsWithoutSig ? false : true>;

// The claim is the one contract here that touches `tx` as well as storage. Paseo
// only, like the game surface it composes with.
type PaseoSatisfiesClaimContract = Assert<PaseoClient extends ClaimChain ? true : false>;
type PreviewnetSatisfiesClaimContract = Assert<PreviewnetClient extends ClaimChain ? true : false>;
type RejectsBogusClaimClient = Assert<ClientWithoutIndividuality extends ClaimChain ? false : true>;

// `claim_airdrop`'s three arguments, pinned by name. `ClaimChain` types them
// structurally, and PAPI encodes whatever object it is handed — so a renamed field
// would encode as `undefined` and fail on chain with nothing local to point at it.
type ClaimAirdropArgs = Parameters<GameTx["claim_airdrop"]>[0];
type ClaimAirdropTakesTheDocumentedArgs = Assert<
    "game_index" extends keyof ClaimAirdropArgs
        ? "airdrop_index" extends keyof ClaimAirdropArgs
            ? "beneficiary" extends keyof ClaimAirdropArgs
                ? true
                : false
            : false
        : false
>;

// The report and offboard builders touch `tx` only. `full_report` and the two vote
// variants are pinned by name, since PAPI encodes whatever object it is handed.
type PaseoSatisfiesReportContract = Assert<PaseoClient extends ReportChain ? true : false>;
type PreviewnetSatisfiesReportContract = Assert<
    PreviewnetClient extends ReportChain ? true : false
>;
type RejectsBogusReportClient = Assert<
    ClientWithoutIndividuality extends ReportChain ? false : true
>;
type ReportArgs = Parameters<GameTx["report"]>[0];
type ReportTakesFullReport = Assert<"full_report" extends keyof ReportArgs ? true : false>;
type ReportVoteVariant = ReportArgs["full_report"][number][number]["type"];
type ReportVotesArePersonAndNotPerson = Assert<
    [ReportVoteVariant] extends ["Person" | "NotPerson"]
        ? ["Person" | "NotPerson"] extends [ReportVoteVariant]
            ? true
            : false
        : false
>;

// `Game.unregister` came with individuality-community#254, which only previewnet runs.
type PreviewnetSatisfiesUnregisterContract = Assert<
    PreviewnetClient extends UnregisterChain ? true : false
>;
type RejectsBogusUnregisterClient = Assert<
    ClientWithoutIndividuality extends UnregisterChain ? false : true
>;

type PaseoSatisfiesArchivedPlayers = Assert<
    PaseoClient extends ArchivedPlayersChain ? true : false
>;
type PreviewnetSatisfiesArchivedPlayers = Assert<
    PreviewnetClient extends ArchivedPlayersChain ? true : false
>;
type DevnetSatisfiesArchivedPlayers = Assert<
    DevnetClient extends ArchivedPlayersChain ? true : false
>;
type RejectsBogusArchivedPlayersClient = Assert<
    ClientWithoutIndividuality extends ArchivedPlayersChain ? false : true
>;

// The read takes the two variants' fields by name, and a decode error is all a rename
// would leave of them.
type ArchivedValue = NonNullable<
    Awaited<
        ReturnType<
            PreviewnetClient["individuality"]["query"]["Game"]["ArchivedPlayers"]["getValue"]
        >
    >
>;
type ArchivedVariantsAreKickableAndUnkickable = Assert<
    [ArchivedValue["type"]] extends ["Kickable" | "Unkickable"] ? true : false
>;
type KickableCarriesItsBlock = Assert<
    Extract<ArchivedValue, { type: "Kickable" }>["value"] extends {
        first_game: number;
        archived_since: number;
    }
        ? true
        : false
>;

// The roster reads, and the candidates read that adds `Game.Game` to them.
// `IndexToPlayer.getValues` takes each `[round, index]` tuple as a single key.
type PaseoSatisfiesRosterContract = Assert<PaseoClient extends RosterChain ? true : false>;
type PreviewnetSatisfiesRosterContract = Assert<
    PreviewnetClient extends RosterChain ? true : false
>;
type PaseoSatisfiesCreditCandidatesContract = Assert<
    PaseoClient extends CreditCandidatesChain ? true : false
>;
type PreviewnetSatisfiesCreditCandidatesContract = Assert<
    PreviewnetClient extends CreditCandidatesChain ? true : false
>;

// The watches take `watchValue` rather than `getValue`, which the pinned contracts
// never name, so a PAPI release that changed its emission shape fails here.
type WatchChains = CurrentGameWatchChain & PlayerWatchChain & ParticipantWatchChain;
type PaseoSatisfiesWatchContracts = Assert<PaseoClient extends WatchChains ? true : false>;
type PreviewnetSatisfiesWatchContracts = Assert<
    PreviewnetClient extends WatchChains ? true : false
>;
type RejectsBogusWatchClient = Assert<
    ClientWithoutIndividuality extends CurrentGameWatchChain ? false : true
>;

// Game sign-up.
type PaseoSatisfiesSignUpContract = Assert<PaseoClient extends SignUpChain ? true : false>;

// The cost read also takes the raw client, for the chain spec that names the token
// and for the unsafe API it reads the play deposit through.
type PaseoSatisfiesSignUpFundsContract = Assert<
    PaseoClient extends SignUpFundsChain ? true : false
>;
type PreviewnetSatisfiesSignUpFundsContract = Assert<
    PreviewnetClient extends SignUpFundsChain ? true : false
>;
type RejectsBogusSignUpFundsClient = Assert<
    ClientWithoutIndividuality extends SignUpFundsChain ? false : true
>;
// `Game.PlayDepositAmount` is not in the typed contract: People runtimes from
// individuality-community#284 on have no such entry, and descriptors refreshed from
// one lose it. While a network's descriptors still carry it, it must be the entry the
// unsafe read expects; once they do not, there is nothing left to compare.
type TypedPlayDeposit<Client> = Client extends {
    individuality: { query: { Game: { PlayDepositAmount: infer Entry } } };
}
    ? Entry
    : SdkPlayDepositEntry;
type PaseoPlayDepositMatchesUnsafeEntry = Assert<
    TypedPlayDeposit<PaseoClient> extends SdkPlayDepositEntry ? true : false
>;
type PreviewnetPlayDepositMatchesUnsafeEntry = Assert<
    TypedPlayDeposit<PreviewnetClient> extends SdkPlayDepositEntry ? true : false
>;
type DevnetPlayDepositMatchesUnsafeEntry = Assert<
    TypedPlayDeposit<DevnetClient> extends SdkPlayDepositEntry ? true : false
>;
// The fee comes from the built sign-up itself, so a real PAPI transaction must fit.
type SignUpTxIsFeeEstimable = Assert<
    ReturnType<GameTx["sign_up_with_account"]> extends FeeEstimable ? true : false
>;

// `SignUpChain` alone cannot reject a chain whose call takes the older `airdrop`
// argument: a `tx` argument is checked contravariantly and excess-property
// checking does not apply between named types, so an interface naming `airdrops`
// is satisfied by such a call. `identifier_key` does not separate them either,
// since `SizedHex<N>`'s brand is optional. Assert on the intersection the read
// takes, where `GameChain` is the half that rejects such a chain.
type PaseoSatisfiesSignUpRead = Assert<PaseoClient extends GameChain & SignUpChain ? true : false>;
type PreviewnetSatisfiesSignUpRead = Assert<
    PreviewnetClient extends GameChain & SignUpChain ? true : false
>;
type DevnetHasTheSignUpRead = Assert<DevnetClient extends GameChain & SignUpChain ? true : false>;

// Devnet's call takes `airdrops`, like paseo's, so the object
// `signUpWithAccountTx` emits encodes the same way on every network.
type DevnetGameTx = DevnetClient["individuality"]["tx"]["Game"];
type DevnetSignUpArgs = Parameters<DevnetGameTx["sign_up_with_account"]>[0];
type DevnetHasTheAirdropsArg = Assert<"airdrops" extends keyof DevnetSignUpArgs ? true : false>;
type DevnetHasNoSingularArg = Assert<"airdrop" extends keyof DevnetSignUpArgs ? false : true>;

// Pinned by name for the same reason `claim_airdrop`'s are: PAPI encodes the
// object it is handed, so a renamed field silently encodes as `undefined`.
type SignUpWithAccountArgs = Parameters<GameTx["sign_up_with_account"]>[0];
type SignUpWithAccountTakesTheDocumentedArgs = Assert<
    "identifier_key" extends keyof SignUpWithAccountArgs
        ? "airdrops" extends keyof SignUpWithAccountArgs
            ? true
            : false
        : false
>;

// `None` is how a player enters no draw, and the only form a recognized player
// can use at all.
type AirdropsArg = SignUpWithAccountArgs["airdrops"];
type AirdropsIsOptional = Assert<undefined extends AirdropsArg ? true : false>;

// Extracted from the enum rather than restated, so a renamed field fails here
// instead of on chain.
type AccountVrfs = Extract<NonNullable<AirdropsArg>, { type: "Account" }>["value"][number];
type AccountVrfHasPreOutputAndProof = Assert<
    "pre_output" extends keyof AccountVrfs
        ? "proof" extends keyof AccountVrfs
            ? true
            : false
        : false
>;

// The VRF types are local copies of the host's, declared here for the same reason
// `AsPersonRingVRFProof` is: so the package keeps no host dependency. Those host
// types are mapped straight off truapi's wire types, so a rename there changes them
// with no line of this repo touched, and the break would land as a runtime
// TypeError rather than a failed typecheck.
type HostVrfSignatureSatisfiesLocal = Assert<
    HostVrfSignature extends AccountVrfSignature ? true : false
>;
type HostVrfItemSatisfiesLocal = Assert<
    HostVrfTranscriptItem extends IndividualityVrfTranscriptItem ? true : false
>;

// Negative controls, so the two above cannot pass vacuously.
type RejectsSignatureMissingProof = Assert<
    { preOutput: Uint8Array } extends AccountVrfSignature ? false : true
>;
type RejectsItemMissingValue = Assert<
    { label: Uint8Array } extends IndividualityVrfTranscriptItem ? false : true
>;

// The lite sign-up surface: the alias binding, the lite-person marker, the
// invite pin, the ring membership entry and the free sign-up call. Paseo,
// previewnet and devnet carry all five; a paseo client without Game is the
// negative control below.
type PaseoSatisfiesLiteSignUpContract = Assert<PaseoClient extends LiteSignUpChain ? true : false>;
type PreviewnetSatisfiesLiteSignUpContract = Assert<
    PreviewnetClient extends LiteSignUpChain ? true : false
>;
type DevnetHasTheLiteSignUpContract = Assert<DevnetClient extends LiteSignUpChain ? true : false>;

// `LiteSignUpChain` alone proves nothing about what the read accepts: it takes
// an intersection and resolves a suffix.
type LiteSignUpReadBase = GameChain & SignUpChain & ScoreContextChain & LiteSignUpChain;
type PaseoSatisfiesTheLiteReadWithATld = Assert<
    PaseoClient extends LiteSignUpReadBase ? true : false
>;
// Both chains resolve the suffix from storage, so the storage overload is the
// live path.
type PaseoSatisfiesTheLiteReadFromStorage = Assert<
    PaseoClient extends LiteSignUpReadBase & NetworkSuffixChain ? true : false
>;
type PreviewnetSatisfiesTheLiteReadFromStorage = Assert<
    PreviewnetClient extends LiteSignUpReadBase & NetworkSuffixChain ? true : false
>;
type DevnetHasTheLiteRead = Assert<DevnetClient extends LiteSignUpReadBase ? true : false>;

// Wider than the reads above: the builder assembles the extrinsic itself, so it
// needs the chain spec and the metadata blob, not just the call.
type PaseoSatisfiesBindContract = Assert<PaseoClient extends LiteAliasBindChain ? true : false>;
type PreviewnetSatisfiesBindContract = Assert<
    PreviewnetClient extends LiteAliasBindChain ? true : false
>;
type DevnetSatisfiesBindContract = Assert<DevnetClient extends LiteAliasBindChain ? true : false>;
type FromPapiSatisfiesBindContract = Assert<
    PapiIndividualityChain<
        PaseoClient["individuality"],
        PaseoClient["raw"]["individuality"]
    > extends LiteAliasBindChain
        ? true
        : false
>;
type RejectsBogusBindClient = Assert<
    ClientWithoutIndividuality extends LiteAliasBindChain ? false : true
>;

// Registering for the game in one call composes every read and builder above
// with the two submission methods PAPI hands back (`createSubmitAndWatch` on a
// transaction, `submitAndWatch` on the client) and `Timestamp.Now`. These are
// the contracts the game's app, its chat worker and the personhood product pass
// a `fromPapi` chain to, so a descriptor change that breaks any of them fails here.
type PaseoSatisfiesGameSeatContract = Assert<PaseoClient extends GameSeatChain ? true : false>;
type PreviewnetSatisfiesGameSeatContract = Assert<
    PreviewnetClient extends GameSeatChain ? true : false
>;
type PaseoSatisfiesSeatBindContract = Assert<PaseoClient extends GameSeatBindChain ? true : false>;
type PreviewnetSatisfiesSeatBindContract = Assert<
    PreviewnetClient extends GameSeatBindChain ? true : false
>;
type PaseoSatisfiesRegistrationContract = Assert<
    PaseoClient extends GameRegistrationChain ? true : false
>;
type PreviewnetSatisfiesRegistrationContract = Assert<
    PreviewnetClient extends GameRegistrationChain ? true : false
>;
type FromPapiSatisfiesRegistrationContract = Assert<
    PapiIndividualityChain<
        PaseoClient["individuality"],
        PaseoClient["raw"]["individuality"]
    > extends GameRegistrationChain
        ? true
        : false
>;
type DevnetHasTheRegistrationContract = Assert<
    DevnetClient extends GameRegistrationChain ? true : false
>;

// Pinned by name for the same reason `sign_up_with_account`'s are: PAPI encodes
// the object it is handed, so a renamed field silently encodes as `undefined` —
// and `account` here is a call argument, not implied by the signer.
type LiteInviteArgs = Parameters<GameTx["sign_up_with_account_lite_invite"]>[0];
type LiteInviteTakesTheDocumentedArgs = Assert<
    "account" extends keyof LiteInviteArgs
        ? "identifier_key" extends keyof LiteInviteArgs
            ? "airdrops" extends keyof LiteInviteArgs
                ? true
                : false
            : false
        : false
>;
type LiteInviteAirdropsIsOptional = Assert<
    undefined extends LiteInviteArgs["airdrops"] ? true : false
>;

// `PeopleLite.AccountToAlias`: the three fields the lite requirement read uses.
// The context matters as much as the alias — a binding outside the score
// context does not satisfy the game's origin check — so it is pinned by name.
type LiteBindingValue = NonNullable<
    Awaited<
        ReturnType<
            PaseoClient["individuality"]["query"]["PeopleLite"]["AccountToAlias"]["getValue"]
        >
    >
>;
type LiteBindingHasTheDocumentedFields = Assert<
    "revision" extends keyof LiteBindingValue
        ? "ring" extends keyof LiteBindingValue
            ? LiteBindingValue["ca"] extends { alias: string; context: string }
                ? true
                : false
            : false
        : false
>;

// `Members.Members` is a double map (collection id, member key), which is what
// lets the membership check be a point read. A collapsed key would silently
// turn the varargs call into a mistyped one, so the arity is pinned.
type MembersKey = Parameters<
    PaseoClient["individuality"]["query"]["Members"]["Members"]["getValue"]
>;
type MembersTakesTwoKeys = Assert<
    MembersKey extends [unknown, unknown, ...unknown[]] ? true : false
>;

type PaseoSatisfiesRingMembership = Assert<PaseoClient extends RingMembershipChain ? true : false>;
type PreviewnetSatisfiesRingMembership = Assert<
    PreviewnetClient extends RingMembershipChain ? true : false
>;
type DevnetSatisfiesRingMembership = Assert<
    DevnetClient extends RingMembershipChain ? true : false
>;
type RejectsBogusRingMembershipClient = Assert<
    ClientWithoutIndividuality extends RingMembershipChain ? false : true
>;

// The slot an `Included` key is filed under, which the read takes as `unknown`.
type RingPositionValue = NonNullable<
    Awaited<ReturnType<PaseoClient["individuality"]["query"]["Members"]["Members"]["getValue"]>>
>;
type IncludedCarriesItsSlot = Assert<
    Extract<RingPositionValue, { type: "Included" }>["value"] extends {
        ring_index: number;
        ring_page: number;
        ring_position: number;
    }
        ? true
        : false
>;

// `Game.Players`: the variant spelling the read keys by. The read goes through the
// unsafe API, which PAPI leaves untyped, so the typed entry stands in for it: the
// same methods, emissions and key, and a value `toPlayerRegistrationState` decodes.
type PlayersEntry = PaseoClient["individuality"]["query"]["Game"]["Players"];
type PlayersKey = Parameters<PlayersEntry["getValue"]>[0];
type PlayersKeyIsAccountOrPerson = Assert<
    PlayersKey extends { type: "Account" | "Person" } ? true : false
>;
type RejectsAliasSpelling = Assert<
    { type: "Alias"; value: string } extends PlayersKey ? false : true
>;
type PaseoPlayersMatchUnsafeEntry = Assert<PlayersEntry extends SdkPlayersEntry ? true : false>;
type PreviewnetPlayersMatchUnsafeEntry = Assert<
    PreviewnetClient["individuality"]["query"]["Game"]["Players"] extends SdkPlayersEntry
        ? true
        : false
>;

type PaseoSatisfiesRegisterContract = Assert<PaseoClient extends RegisterChain ? true : false>;
type PreviewnetSatisfiesRegisterContract = Assert<
    PreviewnetClient extends RegisterChain ? true : false
>;
type DevnetSatisfiesRegisterContract = Assert<DevnetClient extends RegisterChain ? true : false>;
type RejectsBogusRegisterClient = Assert<
    ClientWithoutIndividuality extends RegisterChain ? false : true
>;

type PaseoSatisfiesEligibilityContract = Assert<
    PaseoClient extends RegistrationEligibilityChain ? true : false
>;
type PreviewnetSatisfiesEligibilityContract = Assert<
    PreviewnetClient extends RegistrationEligibilityChain ? true : false
>;
type DevnetSatisfiesEligibilityContract = Assert<
    DevnetClient extends RegistrationEligibilityChain ? true : false
>;
type RejectsBogusEligibilityClient = Assert<
    ClientWithoutIndividuality extends RegistrationEligibilityChain ? false : true
>;

// The same trap as `claim_airdrop`'s pins, and worse: `key` is an `Option`, so a
// renamed argument encodes as `None` — the resume arm `registerPersonhoodTx` never means.
type ScoreTx = PaseoClient["individuality"]["tx"]["Score"];
type RegisterExists = Assert<"register" extends keyof ScoreTx ? true : false>;
type RegisterArgs = Parameters<ScoreTx["register"]>[0];
type RegisterTakesKey = Assert<"key" extends keyof RegisterArgs ? true : false>;
type RegisterKeyIsOptional = Assert<undefined extends RegisterArgs["key"] ? true : false>;

// `ValueQuery` is what lets the read type the threshold as a plain number, and
// `Participants` being optional is what makes "never seen" a null, not a throw.
type ScoreStorage = PaseoClient["individuality"]["query"]["Score"];
type ThresholdValue = Awaited<ReturnType<ScoreStorage["PersonhoodThreshold"]["getValue"]>>;
type ThresholdIsNotOptional = Assert<undefined extends ThresholdValue ? false : true>;
type ParticipantsValue = Awaited<ReturnType<ScoreStorage["Participants"]["getValue"]>>;
type ParticipantsIsOptional = Assert<undefined extends ParticipantsValue ? true : false>;

// `Score.Participants` is read through the unsafe API too, so the typed entry stands
// in for it as `Game.Players`' does: the same methods, emissions and key, and a value
// `toPersonhoodParticipant` decodes, whichever `Recognized` shape the descriptors pin.
type PaseoParticipantsMatchUnsafeEntry = Assert<
    ScoreStorage["Participants"] extends SdkParticipantsEntry ? true : false
>;
type PreviewnetParticipantsMatchUnsafeEntry = Assert<
    PreviewnetClient["individuality"]["query"]["Score"]["Participants"] extends SdkParticipantsEntry
        ? true
        : false
>;
type DevnetParticipantsMatchUnsafeEntry = Assert<
    DevnetClient["individuality"]["query"]["Score"]["Participants"] extends SdkParticipantsEntry
        ? true
        : false
>;

type PolkadotClient = Awaited<ReturnType<typeof getChainAPI<"polkadot">>>;
type PolkadotSatisfiesConsumers = Assert<PolkadotClient extends ConsumersChain ? true : false>;
type PolkadotSatisfiesRingMembership = Assert<
    PolkadotClient extends RingMembershipChain ? true : false
>;
type PolkadotHasSuffixStorage = Assert<PolkadotClient extends NetworkSuffixChain ? true : false>;

// Negative controls: a paseo client with the pallet a contract requires taken out.
// If a contract ever stopped requiring that pallet, its line here would fail.
type ClientWithoutScore = WithoutPallets<PaseoClient, "individuality", "Score">;
type ClientWithoutGame = WithoutPallets<PaseoClient, "individuality", "Game">;
type ClientWithoutNetworkSuffix = WithoutPallets<PaseoClient, "individuality", "NetworkSuffix">;
type ClientWithoutAirdrop = WithoutPallets<PaseoClient, "individuality", "Airdrop">;
type ClientWithoutPeopleAirdrops = WithoutPallets<PaseoClient, "individuality", "PeopleAirdrops">;
type RejectsClientWithoutScore = Assert<
    ClientWithoutScore extends IndividualityChain ? false : true
>;
type RejectsScoreContextWithoutScore = Assert<
    ClientWithoutScore extends ScoreContextChain ? false : true
>;
type RejectsClientWithoutGame = Assert<ClientWithoutGame extends GameChain ? false : true>;
type RejectsClientWithoutNetworkSuffix = Assert<
    ClientWithoutNetworkSuffix extends NetworkSuffixChain ? false : true
>;
// No network has the suffix as a constant any more, so the legacy contract is
// checked against the score-context contract, which has no `Score.Suffix`.
type RejectsScoreContextAsLegacySuffix = Assert<
    ScoreContextChain extends LegacySuffixChain ? false : true
>;
type RejectsClientWithoutAirdrop = Assert<ClientWithoutAirdrop extends AirdropChain ? false : true>;
type RejectsClientWithoutPeopleAirdrops = Assert<
    ClientWithoutPeopleAirdrops extends PeopleAirdropsChain ? false : true
>;
type RejectsSignUpWithoutGame = Assert<ClientWithoutGame extends SignUpChain ? false : true>;
type RejectsRosterWithoutGame = Assert<ClientWithoutGame extends RosterChain ? false : true>;
type RejectsPrizeStatusWithoutGame = Assert<
    ClientWithoutGame extends PrizeStatusChain ? false : true
>;
type RejectsLiteSignUpWithoutGame = Assert<
    ClientWithoutGame extends LiteSignUpChain ? false : true
>;
type RejectsLiteReadWithoutGame = Assert<
    ClientWithoutGame extends LiteSignUpReadBase ? false : true
>;
type RejectsRegistrationWithoutGame = Assert<
    ClientWithoutGame extends GameRegistrationChain ? false : true
>;
type RejectsPlayerWatchWithoutGame = Assert<
    ClientWithoutGame extends PlayerWatchChain ? false : true
>;
type RejectsParticipantWatchWithoutScore = Assert<
    ClientWithoutScore extends ParticipantWatchChain ? false : true
>;
type RejectsClaimWithoutScore = Assert<ClientWithoutScore extends ClaimChain ? false : true>;

// The zero-argument `getChainAPI()` may return any environment's client, and
// Polkadot People does not run the Game pallet, so a Game read requires an explicit network.
// @ts-expect-error Polkadot People has no Game pallet
type AnyPresetLacksGame = Assert<AnyPresetClient extends GameChain ? true : false>;

test("the individuality chain contract is asserted at compile time", () => {
    // The type assertions above are the test. This keeps vitest from reporting
    // the file as an empty suite.
    expect(true).toBe(true);
});
