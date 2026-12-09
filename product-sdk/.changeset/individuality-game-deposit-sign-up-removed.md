---
"@parity/product-sdk-individuality": minor
"@parity/product-sdk": minor
---

Game sign-up now supports People runtimes with or without a play deposit. Older runtimes keep the deposit route.

On runtimes without a deposit, only active players can sign up through the account route. Eligible lite users can still use the lite route. If neither route is available, `readGameSeat` reports `ineligible` rather than `unfunded`, and `registerForGame` returns that outcome without signing.

`readGameSignUpRequirement` reports `NotActivePlayer` for accounts that can't use the account route because they aren't active players. This blocker doesn't apply to lite sign-up. If the chain returns `NotActivePlayer`, `registerForGame` doesn't retry.

**Migration**

- Handle `null` before doing arithmetic with `SignUpFunds.deposit`, `GameSeat.required`, `SeatFacts.required`, or the return value of `seatRequired`. `null` means the runtime has no play deposit.
- Add an `ineligible` case to exhaustive switches over `SeatPath` or `RegisterForGameOutcome.kind`, and a `NotActivePlayer` case for `SignUpBlocker.tag`.
- If you construct `SignUpFundsChain` by hand, provide the `PolkadotClient` at `raw.individuality` instead of supplying a typed `Game.PlayDepositAmount` query. `fromPapi` and `@parity/product-sdk-chain-client` already provide it.
