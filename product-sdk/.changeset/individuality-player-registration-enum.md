---
"@parity/product-sdk-individuality": minor
"@parity/product-sdk": minor
---

**Game sign-up reads and `registerForGame` work on People runtimes before and after the `Game.Players` registration enum, and report a player who unregistered from the game.**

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
