---
"@parity/product-sdk-individuality": minor
"@parity/product-sdk": minor
---

**Personhood, registration, claim and game sign-up reads work on People runtimes before and after `Score.Participants` gained `newly_recognized`, and a newly recognized player enters the prize draws with `Account` VRFs.**

People runtimes built from individuality-community#270 on store a recognized participant as `Recognized { id, newly_recognized }` where older ones store `Recognized(id)`. PAPI's typed API rejects either set of descriptors against the other runtime, so `readPersonhoodState`, `readRegistrationEligibility`, `readClaimEligibility`, `readGameSignUpRequirement`, `readLiteSignUpRequirement`, `readGameSeat`, `registerForGame` and `watchParticipant` failed with `Incompatible runtime entry Storage(Score.Participants)` on the new runtime. They now read `Score.Participants` through the raw client's unsafe API and accept both shapes, with any descriptors.

- `PersonhoodParticipant` has `newlyRecognized`: `true` from the player's `Score.register` until the game next sets their attendance, and always `false` on an older runtime.
- The new runtime takes either draw-entry variant from a newly recognized player, who may not be able to build the `Alias` ring proofs yet. `readGameSignUpRequirement` and `readLiteSignUpRequirement` return `variant: "Account"` for such a player, so `registerForGame` enters them with VRF tickets. They return `"Alias"` for a newly recognized player who cannot mint `Account` VRFs: an alias registrant, or a `keyType` other than `sr25519`.

Migration:

- `IndividualityChain`, `RegistrationEligibilityChain`, `ClaimChain`, `SignUpChain` and `ParticipantWatchChain` now read `Score.Participants` from `raw.individuality.getUnsafeApi()` instead of `individuality.query.Score.Participants`. `fromPapi(client, api)` and `@parity/product-sdk-chain-client` already put the `PolkadotClient` there. A chain built by hand needs the client under `raw.individuality`.
- `PersonhoodParticipant` has a required `newlyRecognized` field, so a participant built by hand for `derivePersonhoodState` or `readyToRegister` needs it.
- `RawRecognition.value` is `bigint | { id: bigint; newly_recognized: boolean }`.
