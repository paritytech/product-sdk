// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type {
    FundingCancelAnswer,
    FundingFrameOutcome,
    FundingUpdate,
    HexString,
} from "@parity/truapi";
import { ok } from "neverthrow";
import { describe, expect, test, vi } from "vitest";

import type { FundingClient } from "./client.js";
import {
    FAST_FUNDING_TIMING,
    type FakeFundingHost,
    createFakeFundingHost,
    resumeAtEveryCheckpoint,
} from "./fake.js";
import { deriveId } from "./ids.js";
import { updateName } from "./order.js";
import { quoted, refuse, validateAsk } from "./quotes.js";
import { screenChannel, screenSession, submitScreenAction } from "./screen.js";
import { type FundingProviderHandlers, PROVIDER_STUCK, serveFunding } from "./serve.js";
import type { FundingSession } from "./session.js";
import { type SavedStateSpec, decodeJson, encodeJson, sessionStateKey } from "./state.js";

const PAYEE = `0x${"ee".repeat(32)}` as HexString;

/** An onramp's order API, idempotent by key, as a provider's own API should be. */
function onramp() {
    const orders = new Map<HexString, string>();
    return {
        orders,
        async createOrder(key: HexString) {
            if (!orders.has(key)) orders.set(key, `order-${orders.size + 1}`);
            return { id: orders.get(key) as string };
        },
    };
}

/** Wait until `ready` holds, polling the fake core. */
async function until(ready: () => boolean, timeoutMs = 2_000) {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
        if (Date.now() > deadline) throw new Error("waited too long");
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
}

// ── a card top-up ──────────────────────────────────────────────────────────

type CardState = { phase: "new" } | { phase: "paid"; order: string };
const CARD_SPEC: SavedStateSpec<CardState> = { version: 1, initial: () => ({ phase: "new" }) };

function cardProvider(api = onramp()): FundingProviderHandlers<CardState> {
    return {
        onQuote: (ask) => {
            const served = validateAsk(ask, { directions: ["In"], min: 10n });
            if (!served.ok) return served.error;
            return quoted({
                quoteId: "q",
                sendAmount: ask.amount,
                receiveAmount: ask.amount,
                providerFee: 0n,
                networkFee: 0n,
                assetDecimals: 2,
            });
        },
        async onAssigned(session) {
            if (session.state.phase === "new") {
                await session.awaitingPayment();
                await session.details({ reference: `ref-${session.intent}` });
                const order = await session.action("order", (key) => api.createOrder(key));
                await session.checkpoint({ phase: "paid", order: order.id });
            }
            await session.paymentReceived({ finalized: true });
            const account = await session.account();
            await session.credit({
                amount: session.amount ?? 0n,
                source: account.topUpSource(),
            });
            await session.delivered();
        },
    };
}

// ── a withdrawal whose payout fails and is refunded ────────────────────────

type PayoutState = { phase: "new" } | { phase: "released" } | { phase: "refunding" };
const PAYOUT_SPEC: SavedStateSpec<PayoutState> = { version: 1, initial: () => ({ phase: "new" }) };

const refundingProvider: FundingProviderHandlers<PayoutState> = {
    onQuote: () => refuse.unavailable(),
    async onAssigned(session) {
        const amount = session.amount ?? 0n;
        if (session.state.phase === "new") {
            const paid = await session.collect({ amount, destination: PAYEE });
            if (paid.tag !== "Completed") return session.fail("Cancelled");
            await session.checkpoint({ phase: "released" });
        }
        if (session.state.phase === "released") {
            await session.converting();
            await session.payout({ tag: "Failed", value: { reason: "the bank refused it" } });
            await session.checkpoint({ phase: "refunding" });
        }
        const reserve = await session.account("reserve");
        await session.refund({ amount, source: reserve.topUpSource() });
    },
};

async function serve<S>(
    host: FakeFundingHost,
    handlers: FundingProviderHandlers<S>,
    spec: SavedStateSpec<S>,
    options: { maxRestarts?: number } = {},
) {
    const controller = new AbortController();
    serveFunding(handlers, {
        client: host.connect(),
        state: spec,
        timing: FAST_FUNDING_TIMING,
        signal: controller.signal,
        ...options,
    });
    return controller;
}

describe("resuming after a crash", () => {
    test("a card top-up resumes from every call without moving funds twice", async () => {
        const api = onramp();
        const { crashPoints } = await resumeAtEveryCheckpoint(
            cardProvider(api),
            CARD_SPEC,
            { direction: "In", amount: 50n },
            {
                outcome: "Delivered",
                updates: ["AwaitingPayment", "PaymentReceived", "Crediting", "Delivered"],
            },
        );
        expect(crashPoints).toBeGreaterThan(5);
        // One order per session id, whatever the crashes: the action's key is fixed.
        expect(new Set(api.orders.values()).size).toBe(1);
    });

    test("a refunded withdrawal resumes from every call", async () => {
        const { crashPoints } = await resumeAtEveryCheckpoint(
            refundingProvider,
            PAYOUT_SPEC,
            { direction: "Out", amount: 30n },
            { outcome: "Released", updates: ["Collecting", "Converting", "Payout", "Refunding"] },
        );
        expect(crashPoints).toBeGreaterThan(5);
    });
});

describe("serveFunding", () => {
    test("delivers a card top-up and names the top-up the session started", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(host, cardProvider(), CARD_SPEC);
        const session = await host.settled(intent);
        worker.abort();
        expect(session.stage).toEqual({ tag: "Delivered", credited: 50n });
        const crediting = session.updates.find((u) => updateName(u) === "Crediting");
        expect(crediting).toEqual({
            tag: "In",
            value: {
                tag: "Crediting",
                value: { topUpId: deriveId(intent, "topup/0"), amount: 50n },
            },
        });
        const topUp = host.log.find((entry) => entry.call === "topUp");
        expect(topUp?.request).toMatchObject({ funding: intent });
    });

    test("keeps the session's state in the worker's storage under its intent", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(host, cardProvider(), CARD_SPEC);
        await host.settled(intent);
        worker.abort();
        const saved = host.log
            .filter((entry) => entry.call === "save")
            .map((entry) => entry.request as { key: string; value: HexString })
            .filter((request) => request.key === sessionStateKey(intent))
            .at(-1);
        expect(decodeJson(saved?.value as HexString)).toMatchObject({
            s: { phase: "paid", order: "order-1" },
        });
    });

    test("answers quotes and refuses what the policy does not serve", async () => {
        const host = createFakeFundingHost();
        const worker = await serve(host, cardProvider(), CARD_SPEC);
        const ask = { direction: "In" as const, rail: "Card" as const, asset: "EUR", amount: 50n };
        expect(await host.ask(ask)).toMatchObject({ tag: "Quoted" });
        expect(await host.ask({ ...ask, amount: 5n })).toEqual(refuse.belowMinimum(10n));
        worker.abort();
    });

    test("an ask the provider cannot answer in time is refused as unavailable", async () => {
        const host = createFakeFundingHost();
        const worker = await serve(
            host,
            { ...cardProvider(), onQuote: () => new Promise(() => {}) },
            CARD_SPEC,
        );
        const ask = { direction: "In" as const, rail: "Card" as const, asset: "EUR", amount: 50n };
        expect(await host.ask(ask)).toEqual(refuse.unavailable());
        worker.abort();
    });

    test("a quote the core could not show is refused as unavailable", async () => {
        const host = createFakeFundingHost();
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                onQuote: (ask) =>
                    quoted({
                        quoteId: "q".repeat(200),
                        sendAmount: ask.amount,
                        receiveAmount: ask.amount,
                        providerFee: 0n,
                        networkFee: 0n,
                        assetDecimals: 2,
                    }),
            },
            CARD_SPEC,
        );
        const ask = { direction: "In" as const, rail: "Card" as const, asset: "EUR", amount: 50n };
        expect(await host.ask(ask)).toEqual(refuse.unavailable());
        worker.abort();
    });

    test("a cancel before funds move stops the session, which the core ends as cancelled", async () => {
        const host = createFakeFundingHost();
        let started: () => void = () => {};
        const waiting = new Promise<void>((resolve) => {
            started = resolve;
        });
        let aborted = false;
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.awaitingPayment();
                    started();
                    await new Promise((_resolve, reject) =>
                        session.signal.addEventListener("abort", () => {
                            aborted = true;
                            reject(new Error("aborted"));
                        }),
                    );
                },
            },
            CARD_SPEC,
        );
        await waiting;
        expect(host.cancel(intent)).toBe("Requested");
        const session = await host.settled(intent);
        worker.abort();
        expect(aborted).toBe(true);
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Cancelled" } });
        expect(session.updates.map(updateName)).toEqual(["AwaitingPayment"]);
    });

    test("session.fail ends the session with its reason", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.awaitingPayment();
                    session.fail("VerificationRefused");
                },
            },
            CARD_SPEC,
        );
        const session = await host.settled(intent);
        worker.abort();
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "VerificationRefused" } });
    });

    test("a session that throws runs again and finishes", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let attempts = 0;
        const handlers = cardProvider();
        const worker = await serve(
            host,
            {
                ...handlers,
                async onAssigned(session) {
                    attempts += 1;
                    if (attempts === 1) throw new Error("the onramp is down");
                    await handlers.onAssigned(session);
                },
            },
            CARD_SPEC,
        );
        const session = await host.settled(intent);
        worker.abort();
        expect(attempts).toBe(2);
        expect(session.stage.tag).toBe("Delivered");
    });

    test("progress the core refuses leaves the session running", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const shown: boolean[] = [];
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    shown.push(
                        await session.progress({
                            tag: "Confirmations",
                            value: { done: 2, required: 3 },
                        }),
                    );
                    shown.push(
                        await session.progress({
                            tag: "Confirmations",
                            value: { done: 4, required: 3 },
                        }),
                    );
                    session.fail("Expired");
                },
            },
            CARD_SPEC,
        );
        const session = await host.settled(intent);
        worker.abort();
        expect(shown).toEqual([true, false]);
        expect(session.detail).toEqual({
            fact: { tag: "Confirmations", value: { done: 2, required: 3 } },
        });
    });
});

describe("funds", () => {
    test("crediting the same part again resumes its top-up", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    const source = (await session.account()).topUpSource();
                    await session.credit({ amount: 50n, source });
                    // A second worker would find the step in its journal; force the
                    // host round trip to show AlreadyExists is a resume.
                    await session.credit({ amount: 50n, source });
                    await session.delivered();
                },
            },
            CARD_SPEC,
        );
        const session = await host.settled(intent);
        worker.abort();
        expect(session.stage).toEqual({ tag: "Delivered", credited: 50n });
        const topUps = host.log.filter((entry) => entry.call === "topUp");
        expect(topUps.map((entry) => (entry.request as { id: HexString }).id)).toEqual([
            deriveId(intent, "topup/0"),
            deriveId(intent, "topup/0"),
        ]);
        expect(topUps.map((entry) => entry.answer)).toEqual(["ok", "AlreadyExists"]);
    });

    test("each part of a credit is a top-up of its own, and there are three", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let thrown: unknown;
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    const source = (await session.account()).topUpSource();
                    await session.credit({ amount: 20n, source });
                    await session.credit({ amount: 30n, source, part: 1 });
                    try {
                        await session.credit({ amount: 1n, source, part: 3 as never });
                    } catch (error) {
                        thrown = error;
                    }
                    await session.delivered();
                },
            },
            CARD_SPEC,
        );
        await host.settled(intent);
        worker.abort();
        expect(thrown).toBeInstanceOf(RangeError);
        const topUps = host.log.filter((entry) => entry.call === "topUp");
        expect(topUps.map((entry) => (entry.request as { id: HexString }).id)).toEqual([
            deriveId(intent, "topup/0"),
            deriveId(intent, "topup/1"),
        ]);
    });

    test("an action cannot take one of the session's own steps", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const thrown: unknown[] = [];
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    for (const step of ["topup/0", "payment", "refund", "payment-seen"]) {
                        await session.action(step, async () => 1).catch((e) => thrown.push(e));
                    }
                    session.fail("Cancelled");
                },
            },
            CARD_SPEC,
        );
        await host.settled(intent);
        worker.abort();
        expect(thrown).toHaveLength(4);
        for (const error of thrown) expect(error).toBeInstanceOf(RangeError);
    });

    test("a step cannot change what it started", async () => {
        const host = createFakeFundingHost();
        host.assign({ direction: "In", amount: 50n });
        let thrown: unknown;
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    const source = (await session.account()).topUpSource();
                    await session.credit({ amount: 50n, source });
                    try {
                        await session.credit({ amount: 60n, source });
                    } catch (error) {
                        thrown = error;
                    }
                    session.fail("Cancelled");
                },
            },
            CARD_SPEC,
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        worker.abort();
        expect(thrown).toBeInstanceOf(TypeError);
    });
});

describe("the core's report order", () => {
    type Setup = {
        host: FakeFundingHost;
        intent: string;
        report: (update: FundingUpdate) => Promise<string>;
        topUp: (id: HexString, amount: bigint) => Promise<string>;
        request: (id: HexString, amount: bigint) => Promise<string>;
        /** Answer the user's cancel with `answer`, and accept or decline the offer. */
        cancelWith: (answer: FundingCancelAnswer, accept?: boolean) => Promise<void>;
    };

    /** A session with `history` stored, then `update` reported. */
    async function reportAfter(
        direction: "In" | "Out",
        setup: (session: Setup) => Promise<void>,
        update: FundingUpdate,
    ): Promise<string> {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction, amount: 10n });
        const client = host.connect();
        const answer = (result: {
            match: (a: () => string, b: (e: unknown) => string) => Promise<string>;
        }) =>
            result.match(
                () => "ok",
                (error) => (error as { value: { value: { tag: string } } }).value.value.tag,
            );
        const helpers: Setup = {
            host,
            intent,
            report: (u) => answer(client.fundingProvider.report({ intent, update: u })),
            topUp: (id, amount) =>
                answer(
                    client.payment.topUp({
                        id,
                        amount,
                        source: { tag: "PrivateKey", value: { sr25519SecretKey: "0x00" } },
                        funding: intent,
                    }),
                ),
            request: (id, amount) =>
                answer(client.payment.request({ id, amount, destination: PAYEE, funding: intent })),
            async cancelWith(cancelAnswer, accept) {
                client.fundingProvider.onAssign(() => ok(undefined));
                client.fundingProvider.onCancel(() => ok(cancelAnswer));
                client.fundingProvider.onSettleCancel(() => ok(undefined));
                host.cancel(intent);
                await until(() => host.session(intent)?.cancel?.tag !== "Requested");
                if (accept !== undefined) host.confirmCancel(intent, accept);
            },
        };
        await setup(helpers);
        return helpers.report(update);
    }

    const A = `0x${"0a".repeat(32)}` as HexString;
    const B = `0x${"0b".repeat(32)}` as HexString;
    const C = `0x${"0c".repeat(32)}` as HexString;
    const D = `0x${"0d".repeat(32)}` as HexString;
    const inbound = (value: Extract<FundingUpdate, { tag: "In" }>["value"]): FundingUpdate => ({
        tag: "In",
        value,
    });
    const outbound = (value: Extract<FundingUpdate, { tag: "Out" }>["value"]): FundingUpdate => ({
        tag: "Out",
        value,
    });
    const awaiting = inbound({ tag: "AwaitingPayment" });
    const received = (finalized: boolean) =>
        inbound({ tag: "PaymentReceived", value: { finalized } });
    const crediting = (id: HexString, amount = 10n) =>
        inbound({ tag: "Crediting", value: { topUpId: id, amount } });
    const collecting = (id: HexString, amount = 10n) =>
        outbound({ tag: "Collecting", value: { paymentId: id, amount } });
    const refunding = (id: HexString, amount: bigint) =>
        outbound({ tag: "Refunding", value: { topUpId: id, amount } });
    const paidOut = outbound({ tag: "Payout", value: { outcome: { tag: "PaidOut" } } });
    const failedPayout = outbound({
        tag: "Payout",
        value: { outcome: { tag: "Failed", value: { reason: "x" } } },
    });
    const failed = (tag: "Cancelled" | "Expired" | "Refunded"): FundingUpdate => ({
        tag: "Failed",
        value: { reason: { tag } },
    });
    const offer = (fee: bigint, refund: bigint): FundingCancelAnswer => ({
        tag: "Offer",
        value: { fee, refund },
    });
    const released = async (s: Setup) => {
        await s.request(A, 10n);
        await s.report(collecting(A));
    };

    // Rows mirror the cases of the core's own `follows`, `report_after_release`
    // and `detail_fits` tests (host_logic/funding.rs in trinity-user-agents).
    test.each<[string, "In" | "Out", (s: Setup) => Promise<void>, FundingUpdate, string]>([
        ["the first step", "In", async () => {}, awaiting, "ok"],
        [
            "a step it already has",
            "In",
            async (s) => void (await s.report(awaiting)),
            awaiting,
            "OutOfOrder",
        ],
        [
            "a step back",
            "In",
            async (s) => void (await s.report(received(true))),
            received(false),
            "OutOfOrder",
        ],
        ["Collecting on a top-up", "In", async () => {}, collecting(A), "OutOfOrder"],
        ["Crediting on a withdrawal", "Out", async () => {}, crediting(A), "OutOfOrder"],
        ["a top-up never started", "In", async () => {}, crediting(A), "NotStarted"],
        [
            "a top-up at another amount",
            "In",
            async (s) => void (await s.topUp(A, 10n)),
            crediting(A, 9n),
            "NotStarted",
        ],
        [
            "a top-up it started",
            "In",
            async (s) => void (await s.topUp(A, 10n)),
            crediting(A),
            "ok",
        ],
        [
            "a top-up named twice",
            "In",
            async (s) => {
                await s.topUp(A, 10n);
                await s.report(crediting(A));
            },
            crediting(A),
            "OutOfOrder",
        ],
        [
            "a fourth top-up",
            "In",
            async (s) => {
                for (const id of [A, B, C]) {
                    await s.topUp(id, 10n);
                    await s.report(crediting(id));
                }
                await s.topUp(D, 10n);
            },
            crediting(D),
            "OutOfOrder",
        ],
        [
            "Delivered with no top-up",
            "In",
            async () => {},
            inbound({ tag: "Delivered" }),
            "OutOfOrder",
        ],
        [
            "Failed once funds move",
            "In",
            async (s) => {
                await s.topUp(A, 10n);
                await s.report(crediting(A));
            },
            failed("Cancelled"),
            "OutOfOrder",
        ],
        [
            "a deposit once funds move",
            "In",
            async (s) => {
                await s.topUp(A, 10n);
                await s.report(crediting(A));
            },
            inbound({
                tag: "Deposit",
                value: {
                    deposit: {
                        tag: "Bank",
                        value: { amount: 1n, currency: "EUR", decimals: 2, reference: "r" },
                    },
                },
            }),
            "OutOfOrder",
        ],
        [
            "Details any time",
            "In",
            async (s) => {
                await s.topUp(A, 10n);
                await s.report(crediting(A));
            },
            { tag: "Details", value: { reference: "r" } },
            "ok",
        ],
        [
            "a progress fact",
            "In",
            async () => {},
            { tag: "Progress", value: { detail: { fact: { tag: "Checked" } } } },
            "ok",
        ],
        [
            "a count past its total",
            "In",
            async () => {},
            {
                tag: "Progress",
                value: { detail: { fact: { tag: "Parts", value: { done: 3, total: 2 } } } },
            },
            "InvalidDetail",
        ],
        [
            "a step after the session failed",
            "In",
            async (s) => void (await s.report(failed("Expired"))),
            awaiting,
            "NotFound",
        ],
        ["a payout before release", "Out", async () => {}, paidOut, "OutOfOrder"],
        ["a payout after release", "Out", released, paidOut, "ok"],
        [
            "a second payout",
            "Out",
            async (s) => {
                await released(s);
                await s.report(paidOut);
            },
            outbound({ tag: "PayoutRetrying" }),
            "OutOfOrder",
        ],
        ["Converting after release", "Out", released, outbound({ tag: "Converting" }), "ok"],
        [
            "Converting twice after release",
            "Out",
            async (s) => {
                await released(s);
                await s.report(outbound({ tag: "Converting" }));
            },
            outbound({ tag: "Converting" }),
            "OutOfOrder",
        ],
        ["a pre-release step after release", "Out", released, collecting(A), "NotFound"],
        [
            "a refund with no failed payout",
            "Out",
            async (s) => {
                await released(s);
                await s.report(paidOut);
            },
            refunding(B, 10n),
            "OutOfOrder",
        ],
        [
            "a refund it started after a failed payout",
            "Out",
            async (s) => {
                await released(s);
                await s.report(failedPayout);
                await s.topUp(B, 10n);
            },
            refunding(B, 10n),
            "ok",
        ],
        [
            "a second refund",
            "Out",
            async (s) => {
                await released(s);
                await s.report(failedPayout);
                await s.topUp(B, 10n);
                await s.report(refunding(B, 10n));
            },
            refunding(B, 10n),
            "OutOfOrder",
        ],
        [
            "a refund above what the user paid",
            "Out",
            async (s) => {
                await released(s);
                await s.report(failedPayout);
                await s.topUp(B, 11n);
            },
            refunding(B, 11n),
            "OutOfOrder",
        ],
        [
            "Failed once a top-up started, though not named",
            "In",
            async (s) => void (await s.topUp(A, 10n)),
            failed("Cancelled"),
            "OutOfOrder",
        ],
        [
            "a refund after an accepted cancel",
            "Out",
            async (s) => {
                await released(s);
                await s.cancelWith(offer(1n, 9n), true);
                await s.topUp(B, 9n);
            },
            refunding(B, 9n),
            "ok",
        ],
        [
            "a refund other than the accepted one",
            "Out",
            async (s) => {
                await released(s);
                await s.cancelWith(offer(1n, 9n), true);
                await s.topUp(B, 8n);
            },
            refunding(B, 8n),
            "OutOfOrder",
        ],
        [
            "a payout that lands after an accepted cancel",
            "Out",
            async (s) => {
                await released(s);
                await s.cancelWith(offer(1n, 9n), true);
            },
            paidOut,
            "ok",
        ],
        [
            "Converting after an accepted cancel",
            "Out",
            async (s) => {
                await released(s);
                await s.cancelWith(offer(1n, 9n), true);
            },
            outbound({ tag: "Converting" }),
            "OutOfOrder",
        ],
        [
            "Failed { Refunded } after an accepted cancel of a top-up",
            "In",
            async (s) => {
                await s.report(received(false));
                await s.cancelWith(offer(1n, 9n), true);
            },
            failed("Refunded"),
            "ok",
        ],
        [
            "another failure after an accepted cancel of a top-up",
            "In",
            async (s) => {
                await s.report(received(false));
                await s.cancelWith(offer(1n, 9n), true);
            },
            failed("Cancelled"),
            "InvalidDetail",
        ],
    ])("%s", async (_name, direction, setup, update, expected) => {
        expect(await reportAfter(direction, setup, update)).toBe(expected);
    });

    test("funds start only for a session that takes them", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 10n });
        const client = host.connect();
        const outcome = await client.payment
            .request({ id: A, amount: 10n, destination: PAYEE, funding: intent })
            .match(
                () => "ok",
                (error) => (error as { value: { value: { tag: string } } }).value.value.tag,
            );
        expect(outcome).toBe("FundingNotServed");
    });

    test("once the provider holds the payment a cancel is a request, never an ending", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 10n });
        await host
            .connect()
            .fundingProvider.report({ intent, update: received(false) })
            .match(
                () => {},
                () => {},
            );
        expect(host.cancel(intent)).toBe("Requested");
        expect(host.cancel(intent)).toBe("Pending");
        expect(host.session(intent)?.stage).toEqual({ tag: "Open" });
    });

    test("a top-up whose credit started is too late to cancel", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 10n });
        await host
            .connect()
            .payment.topUp({
                id: A,
                amount: 10n,
                source: { tag: "PrivateKey", value: { sr25519SecretKey: "0x00" } },
                funding: intent,
            })
            .match(
                () => {},
                () => {},
            );
        expect(host.cancel(intent)).toBe("TooLate");
    });

    test("a second cancel before money moved ends the session", () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 10n });
        expect(host.cancel(intent)).toBe("Requested");
        expect(host.cancel(intent)).toBe("Ended");
        expect(host.session(intent)?.stage).toEqual({
            tag: "Failed",
            reason: { tag: "Cancelled" },
        });
    });

    test("an offer the session cannot make counts as a refusal", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "Out", amount: 10n });
        const client = host.connect();
        client.fundingProvider.onAssign(() => ok(undefined));
        client.fundingProvider.onCancel(() => ok(offer(1n, 9n)));
        host.cancel(intent);
        await until(() => host.session(intent)?.cancel?.tag !== "Requested");
        expect(host.session(intent)?.cancel).toEqual({ tag: "Refused", reason: "" });
    });
});

describe("screen channel", () => {
    test("the worker shows a screen and gets the action the App submits", async () => {
        const host = createFakeFundingHost({
            frame: (): FundingFrameOutcome => ({ tag: "Closed" }),
        });
        const client = host.connect();
        type View = { amount: string };
        type Action = { kind: "confirmed"; at: number };
        const screens = screenChannel<View, Action>("acme", client);
        const intent = host.assign({ direction: "In", amount: 10n });
        let seen: { intent: string; view: View | undefined } | undefined;
        const worker = await serve<{ phase: string }>(
            host,
            {
                onQuote: () => refuse.unavailable(),
                async onAssigned(session: FundingSession<{ phase: string }>) {
                    const action = await screens.show(
                        session,
                        "confirm",
                        { amount: "10" },
                        "confirmed",
                        {
                            onClosed: () => ({ kind: "confirmed", at: 0 }),
                        },
                    );
                    seen = await screenSession<View>("acme", "confirm", client);
                    await submitScreenAction(
                        "acme",
                        session.intent,
                        { kind: "confirmed", at: 1 },
                        client,
                    );
                    await session.closeFrame();
                    expect(action?.kind).toBe("confirmed");
                    session.fail("Cancelled");
                },
            },
            { version: 1, initial: () => ({ phase: "new" }) },
        );
        await host.settled(intent);
        worker.abort();
        expect(seen).toEqual({ intent, view: { amount: "10" } });
        expect(host.log.some((entry) => entry.call === "closeFrame")).toBe(true);
    });
});

// ── cancelling after money moved ───────────────────────────────────────────

const CANCEL_FEE = 2n;

/**
 * A withdrawal that pays out `payoutAfterMs` after the release, and offers to
 * cancel until then for a fee, refunding the rest from its reserve account.
 */
function cancellableWithdrawal({
    payoutAfterMs = 60_000,
    offerFor = 60_000,
}: { payoutAfterMs?: number; offerFor?: number } = {}): FundingProviderHandlers<PayoutState> {
    return {
        onQuote: () => refuse.unavailable(),
        async onAssigned(session) {
            const amount = session.amount ?? 0n;
            if (session.state.phase === "new") {
                const paid = await session.collect({ amount, destination: PAYEE });
                if (paid.tag !== "Completed") return session.fail("Cancelled");
                await session.checkpoint({ phase: "released" });
            }
            await session.converting();
            await session.waitUntil(Date.now() + payoutAfterMs);
            await session.untilCancelDecided();
            await session.payout({ tag: "PaidOut" });
        },
        onCancelRequest: (session) => ({
            offer: {
                fee: CANCEL_FEE,
                refund: (session.amount ?? 0n) - CANCEL_FEE,
                expiresAt: Date.now() + offerFor,
            },
        }),
        async onCancelAccepted(session) {
            const offer = session.cancel;
            if (!offer) throw new Error("no accepted offer");
            const reserve = await session.account("reserve");
            await session.refund({ amount: offer.refund, source: reserve.topUpSource() });
        },
    };
}

/** The user cancels once the withdrawal is released, and answers the offer. */
const cancelOnceReleased = (accept: boolean) => async (host: FakeFundingHost, intent: string) => {
    await until(() => host.session(intent)?.stage.tag === "Released");
    host.cancel(intent);
    await until(() => host.session(intent)?.cancel?.tag === "Offered");
    host.confirmCancel(intent, accept);
};

describe("cancelling after money moved", () => {
    test("an accepted offer stops the payout and refunds the user less the fee", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "Out", amount: 30n });
        const worker = await serve(host, cancellableWithdrawal(), PAYOUT_SPEC);
        await cancelOnceReleased(true)(host, intent);
        const session = await host.settled(intent);
        worker.abort();
        expect(session.updates.map(updateName)).toEqual(["Collecting", "Converting", "Refunding"]);
        expect(session.refund).toEqual({
            id: deriveId(intent, "refund"),
            amount: 30n - CANCEL_FEE,
            refunded: 30n - CANCEL_FEE,
        });
    });

    // A crash between the user's answer and the refund must neither lose the
    // refund nor make it twice.
    test("an accepted cancel resumes from every call without refunding twice", async () => {
        const { crashPoints } = await resumeAtEveryCheckpoint(
            cancellableWithdrawal(),
            PAYOUT_SPEC,
            { direction: "Out", amount: 30n },
            { outcome: "Released", updates: ["Collecting", "Converting", "Refunding"] },
            { drive: cancelOnceReleased(true) },
        );
        expect(crashPoints).toBeGreaterThan(5);
    });

    test("a declined offer lets the payout go through", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "Out", amount: 30n });
        let declined = false;
        const worker = await serve(
            host,
            {
                ...cancellableWithdrawal({ payoutAfterMs: 20 }),
                onCancelDeclined: () => {
                    declined = true;
                },
            },
            PAYOUT_SPEC,
        );
        await cancelOnceReleased(false)(host, intent);
        const session = await host.settled(intent);
        worker.abort();
        expect(declined).toBe(true);
        expect(session.updates.map(updateName)).toEqual(["Collecting", "Converting", "Payout"]);
        expect([...host.funds.values()].map((f) => f.kind)).toEqual(["request"]);
    });

    test("an offer the user leaves open lapses and the payout goes through", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "Out", amount: 30n });
        const worker = await serve(
            host,
            cancellableWithdrawal({ payoutAfterMs: 0, offerFor: 30 }),
            PAYOUT_SPEC,
        );
        await until(() => host.session(intent)?.stage.tag === "Released");
        host.cancel(intent);
        const session = await host.settled(intent);
        worker.abort();
        expect(session.updates.map(updateName)).toContain("Payout");
        expect(host.confirmCancel(intent, true)).toBe("NoOffer");
    });

    test("a provider with no onCancelRequest refuses, and the session carries on", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "Out", amount: 30n });
        const { onCancelRequest: _refuses, ...handlers } = cancellableWithdrawal({
            payoutAfterMs: 300,
        });
        const worker = await serve(host, handlers, PAYOUT_SPEC);
        await until(() => host.session(intent)?.stage.tag === "Released");
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Refused");
        expect(host.session(intent)?.cancel).toEqual({
            tag: "Refused",
            reason: "This payment can no longer be cancelled",
        });
        const session = await host.settled(intent);
        worker.abort();
        expect(session.updates.map(updateName).at(-1)).toBe("Payout");
    });

    test("an accepted cancel of a top-up before its credit ends refunded on the user's rail", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve<CardState>(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.paymentReceived({ finalized: false });
                    await session.untilCancelDecided();
                    await session.waitUntil(Date.now() + 60_000);
                },
                onCancelRequest: () => ({ offer: { fee: 1n, refund: 49n } }),
            },
            CARD_SPEC,
        );
        await until(() => (host.session(intent)?.updates.length ?? 0) > 0);
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Offered");
        expect(host.confirmCancel(intent, true)).toBe("Accepted");
        const session = await host.settled(intent);
        worker.abort();
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Refunded" } });
        expect(host.funds.size).toBe(0);
    });

    test("an open cancel offer holds the step until the core answers, even past its expiry", async () => {
        const host = createFakeFundingHost({ lapseOffers: false });
        const intent = host.assign({ direction: "Out", amount: 30n });
        const worker = await serve(
            host,
            cancellableWithdrawal({ payoutAfterMs: 40, offerFor: 20 }),
            PAYOUT_SPEC,
        );
        await cancelOnceReleasedNoAnswer(host, intent);
        await new Promise((resolve) => setTimeout(resolve, 80));
        expect(host.session(intent)?.updates.map(updateName)).not.toContain("Payout");
        expect(host.confirmCancel(intent, true)).toBe("Lapsed");
        const session = await host.settled(intent);
        worker.abort();
        expect(session.updates.map(updateName).at(-1)).toBe("Payout");
    });
});

/** The user cancels once the withdrawal is released and leaves the offer open. */
async function cancelOnceReleasedNoAnswer(host: FakeFundingHost, intent: string) {
    await until(() => host.session(intent)?.stage.tag === "Released");
    host.cancel(intent);
    await until(() => host.session(intent)?.cancel?.tag === "Offered");
}

// ── money moved on the provider's own rail ─────────────────────────────────

/** A top-up that marks the user's payment seen, then waits for its card to settle. */
function seenTopUp(over: Partial<FundingProviderHandlers<CardState>> = {}) {
    return {
        ...cardProvider(),
        async onAssigned(session: FundingSession<CardState>) {
            await session.awaitingPayment();
            await session.markPaymentSeen();
            await session.untilCancelDecided();
            await session.waitUntil(Date.now() + 60_000);
        },
        ...over,
    } satisfies FundingProviderHandlers<CardState>;
}

describe("cancelling once money moved on the provider's rail", () => {
    test("onCancel refuses in its own words before money moved", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.awaitingPayment();
                    await session.waitUntil(Date.now() + 60_000);
                },
                onCancel: () => ({ refuse: "Your card payment is being processed" }),
            },
            CARD_SPEC,
        );
        await until(() => (host.session(intent)?.updates.length ?? 0) > 0);
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Refused");
        worker.abort();
        expect(host.session(intent)?.cancel).toEqual({
            tag: "Refused",
            reason: "Your card payment is being processed",
        });
        expect(host.session(intent)?.stage).toEqual({ tag: "Open" });
    });

    test("markPaymentSeen is saved, and a cancel no longer stops the session", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let aborted = false;
        const worker = await serve(
            host,
            seenTopUp({
                async onAssigned(session) {
                    await session.awaitingPayment();
                    await session.markPaymentSeen();
                    expect(session.cancellable).toBe(false);
                    session.signal.addEventListener("abort", () => {
                        aborted = true;
                    });
                    await session.waitUntil(Date.now() + 60_000);
                },
            }),
            CARD_SPEC,
        );
        await until(() => host.log.filter((entry) => entry.call === "save").length > 0);
        const stored = await host
            .connect()
            .localStorage.read({ key: sessionStateKey(intent) })
            .match(
                ({ value }) => value,
                () => undefined,
            );
        expect(decodeJson(stored as HexString)).toMatchObject({
            j: { "payment-seen": { kind: "paymentSeen" } },
        });
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Refused");
        expect(aborted).toBe(false);
        worker.abort();
        expect(host.session(intent)?.cancel).toEqual({
            tag: "Refused",
            reason: "This payment can no longer be cancelled",
        });
    });

    test("once the payment is seen, onCancelRequest offers terms and an accepted offer refunds", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            seenTopUp({ onCancelRequest: () => ({ offer: { fee: 1n, refund: 49n } }) }),
            CARD_SPEC,
        );
        await until(() => (host.session(intent)?.updates.length ?? 0) > 0);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Offered");
        expect(host.confirmCancel(intent, true)).toBe("Accepted");
        const session = await host.settled(intent);
        worker.abort();
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Refunded" } });
    });

    // The core sees no report for a payment only marked seen: it asks the
    // worker, and the worker's offer is what turns the cancel into one.
    const markedSeen = (host: FakeFundingHost) =>
        until(() =>
            host.log.some(
                (entry) =>
                    entry.call === "save" &&
                    "payment-seen" in
                        (
                            decodeJson((entry.request as { value: HexString }).value) as {
                                j: object;
                            }
                        ).j,
            ),
        );

    test("markPaymentSeen alone makes a cancel go to an offer", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            seenTopUp({ onCancelRequest: () => ({ offer: { fee: 1n, refund: 49n } }) }),
            CARD_SPEC,
        );
        await markedSeen(host);
        expect(host.session(intent)?.updates.map(updateName)).toEqual(["AwaitingPayment"]);
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Offered");
        worker.abort();
        expect(host.session(intent)?.cancel).toEqual({ tag: "Offered", fee: 1n, refund: 49n });
        expect(host.session(intent)?.stage).toEqual({ tag: "Open" });
    });

    test("as in the core, a second cancel after a refusal ends a session only marked seen", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(host, seenTopUp(), CARD_SPEC);
        await markedSeen(host);
        expect(host.cancel(intent)).toBe("Requested");
        await until(() => host.session(intent)?.cancel?.tag === "Refused");
        expect(host.cancel(intent)).toBe("Ended");
        worker.abort();
        expect(host.session(intent)?.stage).toEqual({
            tag: "Failed",
            reason: { tag: "Cancelled" },
        });
    });

    test("onCancel answers with an offer once money moved, and true still stops before", async () => {
        const host = createFakeFundingHost();
        const offerOnceSeen: FundingProviderHandlers<CardState>["onCancel"] = (session) =>
            session.cancellable ? true : { offer: { fee: 2n, refund: 48n } };
        const seen = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(host, seenTopUp({ onCancel: offerOnceSeen }), CARD_SPEC);
        await until(() => (host.session(seen)?.updates.length ?? 0) > 0);
        await new Promise((resolve) => setTimeout(resolve, 20));
        host.cancel(seen);
        await until(() => host.session(seen)?.cancel?.tag === "Offered");
        expect(host.session(seen)?.cancel).toMatchObject({ fee: 2n, refund: 48n });
        worker.abort();

        const fresh = createFakeFundingHost();
        const intent = fresh.assign({ direction: "In", amount: 50n });
        const second = await serve(
            fresh,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.awaitingPayment();
                    await session.waitUntil(Date.now() + 60_000);
                },
                onCancel: offerOnceSeen,
            },
            CARD_SPEC,
        );
        await until(() => (fresh.session(intent)?.updates.length ?? 0) > 0);
        fresh.cancel(intent);
        const session = await fresh.settled(intent);
        second.abort();
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Cancelled" } });
    });
});

describe("ending a session", () => {
    const storedState = (host: FakeFundingHost, intent: string) =>
        host
            .connect()
            .localStorage.read({ key: sessionStateKey(intent) })
            .match(
                ({ value }) => value,
                () => "unreadable",
            );

    test("a delivered session's state is dropped", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(host, cardProvider(), CARD_SPEC);
        await host.settled(intent);
        await until(() => host.log.some((entry) => entry.call === "save"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        worker.abort();
        expect(await storedState(host, intent)).toBeUndefined();
    });

    test("a failed session's state is dropped", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    await session.checkpoint({ phase: "paid", order: "o" });
                    session.fail("Declined");
                },
            },
            CARD_SPEC,
        );
        await host.settled(intent);
        await new Promise((resolve) => setTimeout(resolve, 20));
        worker.abort();
        expect(await storedState(host, intent)).toBeUndefined();
    });

    test("a session that keeps failing with no money moved ends as provider_stuck", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let attempts = 0;
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned() {
                    attempts += 1;
                    throw new Error("the onramp is down");
                },
            },
            CARD_SPEC,
            { maxRestarts: 2 },
        );
        const session = await host.settled(intent);
        worker.abort();
        expect(attempts).toBe(3);
        expect(session.stage).toEqual({ tag: "Failed", reason: PROVIDER_STUCK });
    });

    test("a session that keeps failing once funds moved keeps running", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let attempts = 0;
        const worker = await serve(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    attempts += 1;
                    await session.markPaymentSeen();
                    throw new Error("the onramp is down");
                },
            },
            CARD_SPEC,
            { maxRestarts: 1 },
        );
        await until(() => attempts >= 5);
        worker.abort();
        expect(host.session(intent)?.stage).toEqual({ tag: "Open" });
        expect(
            host.log.some(
                (entry) =>
                    entry.call === "report" &&
                    (entry.request as { update: FundingUpdate }).update.tag === "Failed",
            ),
        ).toBe(false);
    });
});

describe("screens close once the action comes back", () => {
    async function showAndAnswer(keepOpen: boolean) {
        const host = createFakeFundingHost({ frame: () => "open" });
        const client = host.connect();
        type Action = { kind: "confirmed" };
        const screens = screenChannel<{ amount: string }, Action>("acme", client);
        const intent = host.assign({ direction: "In", amount: 10n });
        let action: Action | undefined;
        const worker = await serve<{ phase: string }>(
            host,
            {
                onQuote: () => refuse.unavailable(),
                async onAssigned(session) {
                    action = await screens.show(session, "confirm", { amount: "10" }, "confirmed", {
                        keepOpen,
                    });
                    session.fail("Cancelled");
                },
            },
            { version: 1, initial: () => ({ phase: "new" }) },
        );
        await until(() => host.log.some((entry) => entry.call === "presentFrame"));
        await submitScreenAction("acme", intent, { kind: "confirmed" }, client);
        await host.settled(intent);
        worker.abort();
        expect(action).toEqual({ kind: "confirmed" });
        return host.log.some((entry) => entry.call === "closeFrame");
    }

    test("the frame closes after the action", async () => {
        expect(await showAndAnswer(false)).toBe(true);
    });

    test("keepOpen leaves it open", async () => {
        expect(await showAndAnswer(true)).toBe(false);
    });

    test("showing the same screen twice waits for a new action, and the route is dropped at the end", async () => {
        const host = createFakeFundingHost({ frame: () => "open" });
        const client = host.connect();
        type Action = { kind: "confirmed"; at: number };
        const screens = screenChannel<{ amount: string }, Action>("acme", client);
        const intent = host.assign({ direction: "In", amount: 10n });
        const seen: number[] = [];
        const worker = await serve<{ phase: string }>(
            host,
            {
                onQuote: () => refuse.unavailable(),
                async onAssigned(session) {
                    for (let i = 0; i < 2; i++) {
                        const action = await screens.show(
                            session,
                            "confirm",
                            { amount: "10" },
                            "confirmed",
                        );
                        seen.push(action?.at ?? -1);
                    }
                    session.fail("Cancelled");
                },
            },
            { version: 1, initial: () => ({ phase: "new" }) },
        );
        const frames = () => host.log.filter((entry) => entry.call === "presentFrame").length;
        await until(() => frames() === 1);
        await submitScreenAction("acme", intent, { kind: "confirmed", at: 1 }, client);
        await until(() => frames() === 2);
        await submitScreenAction("acme", intent, { kind: "confirmed", at: 2 }, client);
        await host.settled(intent);
        await until(() => seen.length === 2);
        await new Promise((resolve) => setTimeout(resolve, 20));
        worker.abort();
        expect(seen).toEqual([1, 2]);
        expect(await screenSession("acme", "confirm", client)).toBeUndefined();
    });

    test("an action the stream hands over while it subscribes is taken", async () => {
        const host = createFakeFundingHost({ frame: () => "open" });
        const client = host.connect();
        type Action = { kind: "confirmed" };
        // A host that answers the subscription with the action at once,
        // before `subscribe` returns.
        const eager = {
            localStorage: {
                ...client.localStorage,
                subscribe: () => ({
                    subscribe(observer: { next?: (item: { value?: HexString }) => void }) {
                        observer.next?.({ value: encodeJson({ kind: "confirmed" }) });
                        return { unsubscribe() {} };
                    },
                }),
            },
        } as unknown as Pick<FundingClient, "localStorage">;
        const screens = screenChannel<{ amount: string }, Action>("acme", eager);
        const intent = host.assign({ direction: "In", amount: 10n });
        let action: Action | undefined;
        const worker = await serve<{ phase: string }>(
            host,
            {
                onQuote: () => refuse.unavailable(),
                async onAssigned(session) {
                    action = await screens.show(session, "confirm", { amount: "10" }, "confirmed");
                    session.fail("Cancelled");
                },
            },
            { version: 1, initial: () => ({ phase: "new" }) },
        );
        await host.settled(intent);
        worker.abort();
        expect(action).toEqual({ kind: "confirmed" });
    });
});

// ── races with the user's cancel ───────────────────────────────────────────

/** The envelope a `save` call writes. */
const envelopeOf = (request: unknown) =>
    decodeJson((request as { value: HexString }).value) as {
        s: { phase: string };
        c?: { state: string };
    };

describe("cancel races", () => {
    test("an accepted cancel survives a racing checkpoint and a restart settles it", async () => {
        // The checkpoint's write is slow, so the user accepts while it is in flight.
        const host = createFakeFundingHost({
            delay: (call, request) => {
                if (call !== "save") return undefined;
                const envelope = envelopeOf(request);
                return envelope.s.phase === "paid" && envelope.c?.state !== "accepted"
                    ? 40
                    : undefined;
            },
        });
        const intent = host.assign({ direction: "In", amount: 50n });
        let checkpointing = false;
        const handlers: FundingProviderHandlers<CardState> = {
            ...cardProvider(),
            async onAssigned(session) {
                await session.paymentReceived({ finalized: false });
                while (session.cancel?.state !== "offered") await session.waitUntil(Date.now() + 2);
                checkpointing = true;
                await session.checkpoint({ phase: "paid", order: "o" });
                await session.waitUntil(Date.now() + 60_000);
            },
            onCancelRequest: () => ({ offer: { fee: 1n, refund: 49n } }),
        };
        const first = await serve(
            host,
            {
                ...handlers,
                // Holds the settling open, so what was stored can be read.
                onCancelAccepted: (session) => session.waitUntil(Date.now() + 60_000),
            },
            CARD_SPEC,
        );
        await until(() => (host.session(intent)?.updates.length ?? 0) > 0);
        host.cancel(intent);
        await until(() => checkpointing);
        expect(host.confirmCancel(intent, true)).toBe("Accepted");
        // Past the slow write, whichever order the two saves land in.
        await new Promise((resolve) => setTimeout(resolve, 100));
        const stored = await host
            .connect()
            .localStorage.read({ key: sessionStateKey(intent) })
            .match(
                ({ value }) => value,
                () => undefined,
            );
        expect(envelopeOf({ value: stored })).toMatchObject({
            s: { phase: "paid" },
            c: { state: "accepted", fee: 1n, refund: 49n },
        });
        first.abort();
        host.crash();

        const second = await serve(host, handlers, CARD_SPEC);
        const session = await host.settled(intent);
        second.abort();
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Refunded" } });
    });

    test("onAssigned that swallows the abort and returns still settles an accepted cancel", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        let settled = false;
        let runs = 0;
        const worker = await serve<CardState>(
            host,
            {
                ...cardProvider(),
                async onAssigned(session) {
                    runs += 1;
                    await session.paymentReceived({ finalized: false });
                    try {
                        await session.waitUntil(Date.now() + 60_000);
                    } catch {
                        // a provider that treats the abort as done
                    }
                },
                onCancelRequest: () => ({ offer: { fee: 1n, refund: 49n } }),
                async onCancelAccepted(session) {
                    settled = true;
                    session.fail("Refunded");
                },
            },
            CARD_SPEC,
        );
        await until(() => (host.session(intent)?.updates.length ?? 0) > 0);
        host.cancel(intent);
        await until(() => host.session(intent)?.cancel?.tag === "Offered");
        expect(host.confirmCancel(intent, true)).toBe("Accepted");
        const session = await host.settled(intent);
        worker.abort();
        expect(settled).toBe(true);
        expect(runs).toBe(1);
        expect(session.stage).toEqual({ tag: "Failed", reason: { tag: "Refunded" } });
    });

    test("a finished session answers a repeated cancel and decision without running again", async () => {
        const host = createFakeFundingHost();
        const intent = host.assign({ direction: "In", amount: 50n });
        const client = host.connect();
        type Handler = (request: unknown, context: { signal: AbortSignal }) => unknown;
        const handlers: { cancel?: Handler; settle?: Handler } = {};
        const listening = {
            ...client,
            fundingProvider: {
                ...client.fundingProvider,
                onCancel: (handler: Handler) => {
                    handlers.cancel = handler;
                    return client.fundingProvider.onCancel(handler as never);
                },
                onSettleCancel: (handler: Handler) => {
                    handlers.settle = handler;
                    return client.fundingProvider.onSettleCancel(handler as never);
                },
            },
        } as unknown as FundingClient;
        let runs = 0;
        const provider = cardProvider();
        const controller = new AbortController();
        serveFunding(
            {
                ...provider,
                async onAssigned(session) {
                    runs += 1;
                    await provider.onAssigned(session);
                },
            },
            {
                client: listening,
                state: CARD_SPEC,
                timing: FAST_FUNDING_TIMING,
                signal: controller.signal,
            },
        );
        await host.settled(intent);
        await new Promise((resolve) => setTimeout(resolve, 20));
        const signal = new AbortController().signal;
        const cancel = (await handlers.cancel?.({ intent }, { signal })) as {
            isOk(): boolean;
            value: FundingCancelAnswer;
        };
        const settle = (await handlers.settle?.(
            { intent, decision: { tag: "Accepted", value: { fee: 1n, refund: 49n } } },
            { signal },
        )) as { isOk(): boolean };
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.abort();
        expect(cancel.isOk()).toBe(true);
        expect(cancel.value).toEqual({
            tag: "Refused",
            value: { reason: "This payment is already complete" },
        });
        expect(settle.isOk()).toBe(true);
        expect(runs).toBe(1);
    });
});

describe("a payout before the release", () => {
    test("waits for a release that comes more than 10 s later", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        try {
            const host = createFakeFundingHost({ paymentDelayMs: 12_000 });
            const intent = host.assign({ direction: "Out", amount: 30n });
            const controller = new AbortController();
            serveFunding<PayoutState>(
                {
                    onQuote: () => refuse.unavailable(),
                    // Reports the payout while the payment is still completing,
                    // as a provider whose payout rail runs on its own might.
                    async onAssigned(session) {
                        const collected = session.collect({ amount: 30n, destination: PAYEE });
                        while (!host.session(intent)?.updates.length) {
                            await new Promise((resolve) => setTimeout(resolve, 10));
                        }
                        await session.payout({ tag: "PaidOut" });
                        await collected;
                    },
                },
                { client: host.connect(), state: PAYOUT_SPEC, signal: controller.signal },
            );
            await vi.advanceTimersByTimeAsync(11_000);
            expect(host.session(intent)?.stage.tag).toBe("Open");
            await vi.advanceTimersByTimeAsync(5_000);
            controller.abort();
            const session = host.session(intent);
            expect(session?.stage.tag).toBe("Released");
            expect(session?.updates.map(updateName)).toEqual(["Collecting", "Payout"]);
        } finally {
            vi.useRealTimers();
        }
    });
});
