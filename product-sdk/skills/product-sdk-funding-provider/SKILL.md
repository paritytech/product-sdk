---
name: product-sdk-funding-provider
description: >
  Build a funding provider's worker with product-sdk: the product that moves value into or out of the
  user's balance when the user picks it in the host's add / withdraw sheet.
  Use when: writing or debugging a funding provider, answering quote asks, crediting the user with a
  top-up, collecting a withdrawal and paying out, refunding a failed payout, answering a cancel,
  showing KYC or an onramp widget, reporting progress, saving session state, or testing that a provider
  resumes after a crash without moving funds twice.
  Covers @parity/product-sdk-host/funding-provider (serveFunding, FundingSession, validateAsk, quoteId,
  quoteProblem, screenChannel, deriveEntropyAccount, fundingNetworkIconPath, fundingTokenIconPath) and
  @parity/product-sdk-host/testing (createFakeFundingHost, resumeAtEveryCheckpoint).
---

# Funding providers

A funding provider is a product whose **worker** runs funding sessions. The user picks it in the host's
add or withdraw sheet; the core assigns it the session; its worker takes the user's payment on its own
rail and credits the user with a top-up (in), or collects the user's CASH with a payment request and pays
the user out (out). The core decides the outcome from the top-ups and payments the worker names: the
worker never declares success itself.

| Import | Purpose |
|--------|---------|
| `@parity/product-sdk-host/funding-provider` | `serveFunding`, the session, quotes, screens, accounts |
| `@parity/product-sdk-host/testing` | a fake funding core, and the resume-at-every-crash harness |

It is a subpath of the host package, so products that are not funding providers do not carry it. The RFC
behind it is `docs/rfcs/funding-modality.md` in `paritytech/trinity-user-agents`; the wire API is the
`FundingProvider` trait of `@parity/truapi`.

## How the core and the worker talk

The core calls the worker, and awaits one answer to each call:

| Core calls | `serveFunding` hands it to |
|---|---|
| `quote` | `onQuote(ask)` |
| `assign` | `onAssigned(session)`, once the session's state is loaded |
| `cancel` | `onCancel` in any phase; without its full answer, stop before money moved and `onCancelRequest` after |
| `settleCancel` | `onCancelAccepted` on `Accepted`, `onCancelDeclined` on `Declined` |

The worker calls the core to `report` progress and to `presentFrame` / `closeFrame` its screens, and the
host to move funds (`payment.topUp`, `payment.request`). Once the worker connects and a user is signed in,
the core assigns it every session it still serves, then repeats every cancel and cancel decision it never
heard answered. That is how a restarted worker resumes: there is nothing to replay on the worker's side.

`serveFunding` gets its client from the host transport, the same one `getTruApi()` returns; a worker
needs no port or global of its own. In a test, pass `client`.

## The shape of a whole provider

```ts
import { serveFunding, validateAsk, quoted, quoteId } from "@parity/product-sdk-host/funding-provider";

type State = { phase: "new" } | { phase: "paid"; order: string };

serveFunding<State>(
    {
        onQuote: (ask) => {
            const served = validateAsk(ask, { directions: ["In"], countries: { Card: ["PT", "ES"] }, min: 10n });
            return served.ok ? quoted(price(ask)) : served.error;
        },
        async onAssigned(session) {
            if (session.state.phase === "new") {
                await session.awaitingPayment();
                const order = await session.action("order", (key) => myApi.createOrder({ idempotencyKey: key }));
                const page = await session.presentPage(order.widgetUrl, "https://pay.example/done");
                if (page.tag !== "Returned" || page.params.get("status") !== "paid") session.fail("Cancelled");
                await session.checkpoint({ phase: "paid", order: order.id });
            }
            await session.paymentReceived({ finalized: true });
            const account = await session.account();
            await session.credit("topup/0", { amount: session.amount!, source: account.topUpSource() });
            await session.delivered();
        },
    },
    { state: { version: 1, initial: () => ({ phase: "new" }) } },
);
```

`onAssigned` is written as a phase machine on `session.state`, because **it runs again after every
restart**: the core assigns every session still in flight when the worker comes back, and the session
reads the state it last checkpointed.

## The one rule: save before you act

A worker can be killed between any two lines. The library makes the dangerous steps safe by construction:

- **Funds move only through journaled steps.** `credit`, `collect` and `refund` (and the lower-level
  `topUp` and `request`) write their step to a journal and save it **before** asking the host to move
  funds, for this session (`funding: intent`, which the core needs to let a report name them). The id comes
  from `deriveId(intent, step)`, so a restarted worker asks again under the same id and the host answers
  `AlreadyExists`, or the core answers that it no longer takes funds because it settled them: the funds
  move once, and the session carries on from their report and status.
- **External calls go through `session.action(step, run)`.** `run` gets the step's id; pass it to your
  API as the idempotency key. A step that started but did not finish runs again with the same key; a
  finished one returns its saved result.
- **Your own progress goes through `session.checkpoint(next)`.** Checkpoint the phase you are entering,
  then do it. `state` only changes once it is stored. Saves run one at a time, each written from what the
  ones before it stored, so a slow checkpoint never writes back over a cancel the user accepted meanwhile.
- **Waits are saved too.** Save the time you wait for, then `session.waitUntil(at)`, so a restart waits
  only the rest.

Steps by convention: `"topup/0"`, `"topup/1"`, `"topup/2"` (the core takes three top-ups per session),
`"payment"`, `"refund"`, `"order"`.

The state lives in the worker's own host storage, under `sessionStateKey(intent)`
(`product-sdk:funding-provider:session:<intent>`); keep your own keys out of that prefix. It is JSON with
bigints kept as they are, inside a versioned envelope. Bump `version` on an incompatible change and give
`migrate`; anything unreadable starts the session from `initial`, but the journal survives, so funds still
never move twice. A full storage throws `StorageFullError`. The state is dropped once the session ends;
it stays while the core may still hand the session back (a cancel answered `Stopped`, or a failure the core
refused because funds are moving).

## Reports

Report through the helpers: `awaitingPayment`, `paymentReceived`, `converting`, `delivered`, `deposit`,
`details`, `payout`, `payoutRetrying`, and `fail(reason)`. `crediting`, `collecting` and `refunding` are
sent for you by `credit`, `collect` and `refund`. On the wire an inbound step is `{ tag: "In", value }`
and an outbound one `{ tag: "Out", value }`; `updateName(update)` gives the step's own name.

`session.progress(fact, atMs?)` tells the host what the provider is doing within the current step, for the
line under its status: `Confirmations { done, required }`, `Parts`, `Attempt`, `Scheduled`, `ExpectedBy`,
`InReview`, `SentByBank`, `PriceChecked`, `Checked`, or `Other { text }` as a last resort. The host words
it and shows the latest until the session moves on. A fact the core refuses (a count past its total, a
fact for another rail) resolves `false` and changes nothing.

The core only takes updates forward. After a restart a report may already be stored; the session knows
the core's last step and answers `"already"` instead of sending it, and an `OutOfOrder` on funds this
session started also counts as already reported. A payout report the core refuses `OutOfOrder` before it
released the withdrawal waits for the session's payment to complete, however long that takes, then is
sent again; only once the payment completed does a refusal that persists count as already reported. Any
other `OutOfOrder`, a `NotStarted` or an `InvalidDetail` is a provider bug
and throws `ReportRefusedError`. `NotFound` throws `SessionOverError`: the session ended, and
`serveFunding` ends it quietly and drops its state.

How a session ends:

| `onAssigned` | Becomes |
|---|---|
| resolves | the session is done for this provider; a later cancel is answered `Refused` ("This payment is already complete") without running it again |
| `session.fail("Declined")` | reported `Failed { Declined }`, unless funds are moving |
| user cancel before money moved | answered `Stopped`; the core ends it `Failed { Cancelled }` |
| user accepts a cancel offer | `onAssigned` is stopped and `onCancelAccepted` settles the cancel, even when `onAssigned` swallows the abort and resolves |
| any other throw | logged, and the session runs again after a doubling wait |
| `maxRestarts` throws in a row (default 6) | if no money moved: reported `Failed { Other { code: "provider_stuck" } }` (`PROVIDER_STUCK`); if it did, it keeps running again |

## Cancelling

Before money moved (`session.cancellable`: nothing started, the user's payment not reported received, and
not marked seen) a cancel stops the session by default: `session.signal` aborts and the core ends it as
cancelled. Pass `session.signal` to everything that waits, so a cancel unwinds at once.

Money often moves on the provider's own rail before the provider can report it received: the user
confirmed a card or bank payment on its screen, or part of a crypto deposit landed. Call
`await session.markPaymentSeen()` then; it is saved before it returns, and from then on a cancel no longer
stops the session. It stays in the worker: the core sees no report for it, so it still asks the worker
and takes its offer or refusal, but a second cancel after a refusal ends the session as cancelled, as
before money moved. Report `paymentReceived` as soon as you can, and offer rather than refuse until then.
The fake core does the same.

`onCancel` answers a cancel in any phase, in full: `{ stop: true }` (only while `session.cancellable`),
`{ offer: { fee, refund, expiresAt? } }`, or `{ refuse: "your own words" }`. A boolean is shorthand while
cancellable (`true` stops, `false` refuses; a second cancel from the user ends the session anyway); once
money moved, a boolean or no `onCancel` leaves the answer to `onCancelRequest`.

After money moved a cancel is a request, and only the provider can end the session:

```ts
onCancelRequest: (session) =>
    canStillUndo(session)
        ? { offer: { fee: FEE, refund: session.amount! - FEE, expiresAt: Date.now() + 5 * 60_000 } }
        : { refuse: "The payout already left" },
async onCancelAccepted(session) {
    const reserve = await session.account("reserve");
    await session.refund("refund", { amount: session.cancel!.refund, source: reserve.topUpSource() });
},
```

- The host shows the offer to the user. `onCancelAccepted` runs once they accept, after `onAssigned` was
  stopped, on a fresh signal: refund a withdrawal with exactly the accepted `refund`, or
  `session.fail("Refunded")` a top-up whose payment goes back on the user's rail (the default for a
  top-up, and the only failure the core takes once the user accepted).
- The core takes an offer only where one fits: a top-up whose credit has not started, for at most its
  amount, or a released withdrawal whose payout and refund were not reported, for at most what it debited.
  Anything else counts as a refusal.
- A declined or lapsed offer calls `onCancelDeclined` and `onAssigned` carries on. While an offer is open,
  call `await session.untilCancelDecided()` before the step the cancel would undo, the credit or the payout:
  it returns once the core passes on that the user declined it or that it lapsed, and throws when the user
  accepted. The core decides lapsing, so it waits past `expiresAt` until the core says so, and a saved offer
  is made again unchanged when the core asks again. A payout that lands first wins: the session ends paid
  out.
- With no `onCancelRequest` every cancel after money moved is refused. The core refuses a cancel of a
  top-up whose credit started; the provider is not asked.
- The offer and an acceptance are saved with the session, and the core repeats an unanswered cancel and an
  accepted offer after a restart, so a cancel settles once.

## A withdrawal

```ts
async onAssigned(session) {
    if (session.state.phase === "new") {
        const paid = await session.collect("payment", { amount: session.amount!, destination: MY_ACCOUNT });
        if (paid.tag !== "Completed") session.fail("Cancelled");
        await session.checkpoint({ phase: "released" });
    }
    if (session.state.phase === "released") {
        const outcome = await session.holdWorker("payout", () => myApi.payout(...));
        await session.payout(outcome.ok ? { tag: "PaidOut" } : { tag: "Failed", value: { reason: outcome.reason } });
        await session.checkpoint({ phase: outcome.ok ? "done" : "refunding" });
    }
    if (session.state.phase === "refunding") {
        const reserve = await session.account("reserve");
        await session.refund("refund", { amount: session.amount!, source: reserve.topUpSource() });
    }
}
```

`collect` throws `PaymentRefusedError` when the user rejects the payment, cannot cover it, or never
answers the prompt (`Unanswered`). The session is released once the user's payment completes;
`converting`, `payoutRetrying`, `payout` and `refunding` only make sense after that; sent before, they
wait for the payment to complete and are sent again, with no time limit. A failed payout, or a cancel the user accepted, is refunded
with a top-up the provider names in `Refunding`; the core ends the session once it is claimed.

## Quotes

`onQuote` answers every ask the core sends, whatever the provider's manifest routes say. It has 9 s (the
core waits 10). `validateAsk(ask, policy)` refuses what the provider does not serve, `refuse.*` builds
other refusals, `quoted(quote)` answers. The core drops a quote it cannot show: an id that is empty, longer
than 128 characters or holds control characters; a quote that does not price the ask's amount
(`receiveAmount` for In, `sendAmount` for Out); one that moves nothing, charges more in fees than the user
sends, or has expired. `quoteProblem(ask, quote)` names the problem, and `serveFunding` answers such a quote
`Refused { Unavailable }` and logs it, so it does not vanish silently.

The assignment hands back only the chosen `FundingQuote`, not the rail, asset or network it priced: put
them in the id with `quoteId.encode(terms)` and read them back with `quoteId.decode(session.quote!.quoteId)`.
The id is short enough for the core; `encode` throws a `RangeError` for terms that do not fit, which a long
`extra` can cause. The id is not authenticated; keep prices you must trust on your own servers and put
their reference in `extra`.

## Screens

- `session.presentPage(url, returnUrl)` shows an external https page, such as an onramp widget. When it
  navigates to `returnUrl` the host closes it and you get the URL and its query.
- `session.presentApp(route)` shows a route of your own App, with `intent` in its query.
- A screen never opens on its own: the host opens it at once while the user looks at the session, or once
  they tap its notice, and until then the call waits. A newer screen replaces a waiting one, which resolves
  `Dismissed`. `session.closeFrame()` closes the screen once you are done with it, such as a card payment
  the user made; the host shows the session's progress instead.
- `screenChannel(prefix)` lets an App screen hand the user's choice back to the worker through host
  storage: the worker `show`s a view and waits for an action of a kind; the App reads it with
  `screenSession(prefix, route)` and answers with `submitScreenAction(prefix, intent, action)`. `show`
  closes the frame once the action comes back, so the host shows the session's progress; pass
  `keepOpen: true` to leave it open. An action is returned once and then cleared, so showing the same
  screen again waits for a new one; checkpoint what it decided before you show the next screen, as a
  restart in between asks the user again.

## Icons

The host shows a network and a token icon next to each route and quote, read from the provider's own
worker archive, the executable that declares `includes.funding` (not the app archive). Paths are relative to
that archive's root:

| Path | Name |
|---|---|
| `funding/icons/networks/<network>.png` | the network id the provider quotes under, lowercase: `polkadot`, `bitcoin`, `ethereum`, `solana`, `tron` |
| `funding/icons/tokens/<token>.png` | the token symbol, lowercase: `dot`, `usdc`, `usdt`, `btc`, `eth`, `sol`, `trx`, `dotusd` |

- PNG, square, 96×96 px, transparent background. Not SVG: the hosts cannot render it.
- Names use only `[a-z0-9-]` after lowercasing. An id with anything else gets no icon.
- A missing icon is fine: the host shows a monogram. It never uses another provider's icon.

`fundingNetworkIconPath(network)` and `fundingTokenIconPath(symbol)` give the path the host looks up, or
`undefined` when the id gets no icon. `FUNDING_ICON_SIZE` is the size.

## Accounts

`session.account(label)` derives an sr25519 account from host entropy, scoped to the user and your
product: the same after a restart, with no secret to store. `"session/<intent>"` (the default) for one
session, `"reserve"` for one per user. `topUpSource()` is what `credit` and `refund` take to pull its
funds into the user's balance.

## Testing

```ts
import { createFakeFundingHost, resumeAtEveryCheckpoint } from "@parity/product-sdk-host/testing";

test("resumes from every crash", async () => {
    await resumeAtEveryCheckpoint(handlers, SPEC, { direction: "In", amount: 50n }, {
        outcome: "Delivered",
        updates: ["AwaitingPayment", "PaymentReceived", "Crediting", "Delivered"],
    });
});
```

The fake calls the worker's handlers as the core does, follows the core's rules for a session, and
settles at once from status scripts you can set. `resumeAtEveryCheckpoint` runs the session once, then
once more for every call the worker makes (storage writes included), crashing it right after that call and
resuming a fresh worker on the storage the host kept. It fails if the session ends differently, if funds
start under a different id than without a crash, or if a report is refused `NotStarted`. `updates` lists
step names as `updateName` gives them. Pass `drive` to act as the user during every run, such as cancelling
once the withdrawal is released and accepting the offer with `host.cancel(intent)` and
`host.confirmCancel(intent, true)`. Use `createFakeFundingHost` directly for anything else: asks, cancels,
frames, faults. `frame: () => "open"` keeps a frame open until `closeFrame`, `lapseOffers: false`
leaves an offer open past its expiry until `confirmCancel` finds it lapsed, `paymentDelayMs` holds a
payment's completion and the release, and `delay` holds a call's answer like a slow host.

## Not in this module

How you take payments, price, convert and pay out stays yours: those are the provider's business. Never
port code from getcash into product-sdk: it is GPL-3.0, and a test fails if any package imports it.
