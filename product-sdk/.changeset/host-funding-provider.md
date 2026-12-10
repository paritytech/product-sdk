---
"@parity/product-sdk": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-crypto": minor
"@parity/product-sdk-keys": minor
---

**Funding providers: `@parity/product-sdk-host/funding-provider`, the worker side of the funding modality.**

A new subpath, so products that are not funding providers do not carry it. `serveFunding(handlers, { state })` answers the calls the core makes to a provider's worker through the `FundingProvider` API of `@parity/truapi`: `onQuote` prices an ask, `onAssigned` runs a session the core assigns, and the core's cancels and the user's answers to cancel offers reach `onCancel`, `onCancelRequest`, `onCancelAccepted` and `onCancelDeclined`. It gets its client from the host transport, like `getTruApi()`. Once the worker connects the core assigns it every session it still serves and repeats every cancel call it never heard answered, so a restarted worker carries on; a session that stops on an error runs again after a doubling wait.

- A `FundingSession` keeps the provider's state in a versioned envelope in the worker's own host storage, under `sessionStateKey(intent)`, reports under the core's ordering rules (`awaitingPayment`, `paymentReceived`, `converting`, `delivered`, `deposit`, `details`, `payout`, `payoutRetrying`, `fail`, and `progress(fact, atMs?)` for the line under the host's status), and moves funds only through journaled steps (`credit`, `collect`, `refund`, `topUp`, `request`, `action`) saved before the host is asked, for the session, under ids from `deriveId(intent, step)`, so a worker that restarts never moves funds twice.
- A cancel before money moved answers `Stopped` and aborts `session.signal`, and the core ends the session as cancelled. After, it is a request the provider answers with an offer the host shows the user or a refusal; `onCancelAccepted` settles an accepted one, and `untilCancelDecided` waits on an open one before the step it would undo.
- Quotes: `validateAsk`, `refuse` and `quoted`; `quoteId` puts the terms a quote priced in an id of at most 128 characters; `quoteProblem` names why the core would not show a quote, and `serveFunding` answers such a quote as unavailable.
- Screens: `presentApp`, `presentPage`, `closeFrame`, and `screenChannel` / `screenSession` / `submitScreenAction` to hand the user's choice back to the worker. Accounts: `deriveEntropyAccount` and `session.account(label)` derive sr25519 accounts from host entropy.
- Errors: `FundingFailed`, `SessionOverError`, `ReportRefusedError`, `TopUpRefusedError`, `PaymentRefusedError` (with `Unanswered` for a prompt the user never answered), `StorageFullError`, `FundingAbortedError`, and `isTransient` / `hostErrorTag`.
- Icons: providers ship network and token icons in their worker archive, at `funding/icons/networks/<network>.png` and `funding/icons/tokens/<token>.png` (lowercase, `[a-z0-9-]`; square 96×96 PNG, transparent background); `fundingNetworkIconPath`, `fundingTokenIconPath`, `FUNDING_ICONS_DIR` and `FUNDING_ICON_SIZE` give the paths.

`@parity/product-sdk-host/testing` gains `createFakeFundingHost`, a fake funding core that calls the worker's handlers and follows the core's rules, cancel offers and their lapsing included, and `resumeAtEveryCheckpoint`, which crashes a provider after every call it makes and checks it resumes without moving funds twice. `@parity/product-sdk-crypto` gains `sr25519KeypairFromSeed` and `sr25519Sign` (re-exported from `@parity/product-sdk-keys`), which expand a 32-byte seed into the 64-byte secret a payment top-up's `PrivateKey` source takes.
