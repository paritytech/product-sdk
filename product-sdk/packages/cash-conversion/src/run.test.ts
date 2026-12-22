// A run's loop, driven with scripted ticks so each rule shows on its own: what a tick's answer
// does to the run, what counts as worked time, where the state is saved and how a stop ends it.
// The last tests put the real tick under the loop, against chains that do not answer.

import { STACK_GENESIS } from "@parity/product-sdk-descriptors/stacks";
import {
    type Result,
    err,
    isErrorOf,
    normalizeError,
    ok,
    unwrapErr,
    unwrapOk,
} from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { describe, expect, it } from "vitest";
import { assetHubLocal } from "./asset.js";
import type { CashTransfer } from "./cash-transfer.js";
import {
    CashConversionError,
    CashConversionInputError,
    FundingHeldError,
    FundingPriceError,
    FundingShortfallError,
    FundingTimeoutError,
    FundingTrappedError,
    NoCashTransferError,
    NoPoolPriceError,
    StackDescriptorError,
    attempt,
} from "./errors.js";
import type { FundingStep, TickInput, TickOutcome, TickState } from "./pipeline.js";
import type { FundingQuote } from "./quote.js";
import {
    type FundingRunInput,
    type FundingRunState,
    type FundingRunStatus,
    driveTicks,
    freshFundingRunState,
    runFunding,
} from "./run.js";
import { NETWORK } from "./sizing.fixture.js";
import { peopleUnder } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

const TARGET = 10_000_000n;

/** A quote on the pool fed with the native. */
const POOL_QUOTE: FundingQuote = {
    target: TARGET,
    slippageBps: 100n,
    route: { tier: "pool" },
    sizing: {
        feesIn: "native",
        remoteFeeBuffer: 1_000n,
        keepNativeForFees: 400_000_000n,
        askedDeposit: 41_000_000_000n,
    },
};

/** A quote on the PSM, whose gate no pool's price moves. */
const PSM_QUOTE: FundingQuote = {
    target: TARGET,
    slippageBps: 100n,
    route: { tier: "psm", external: assetHubLocal(1984), feeRate: 5_000 },
    sizing: {
        feesIn: "asset",
        remoteFeeBuffer: 1_000n,
        quotedDeposit: 10_100_000n,
        askedDeposit: 10_200_000n,
        dispatchFee: 5_000n,
        heldBack: 70_000n,
    },
};

/** An account id of 32 bytes, which is all a tick reads of a signer before the chains. */
const SIGNER = { publicKey: new Uint8Array(32).fill(1) } as unknown as CommonSignerTxCreator;

/** A tick's answer at `step`, with `deposit` on the account. */
const at = (step: FundingStep, deposit = 0n): TickOutcome => ({
    step,
    balances: { deposit, cashOnPeople: 0n },
    submitted: false,
    settled: false,
});
const SETTLED: TickOutcome = {
    step: "done",
    balances: { deposit: 0n, cashOnPeople: TARGET },
    submitted: false,
    settled: true,
};

/** What a scripted tick is handed: the tick's own arguments, and the run's clock to move. */
interface Pass {
    input: TickInput;
    state: TickState;
    clock: { now: number };
}
type Answer = TickOutcome | CashConversionError;
type Scripted = (pass: Pass) => Answer | Promise<Answer>;

/** A tick that sees funds for the first time, as a tick past `await-deposit` does. */
const seeingFunds =
    (answer: TickOutcome | CashConversionError): Scripted =>
    ({ state, clock }) => {
        state.fundsSeenAt ??= clock.now;
        return answer;
    };

/** `step`, as a tick the clock moves on by `ms` under before the next one begins. */
const lasting =
    (ms: number, step: Scripted): Scripted =>
    async (pass) => {
        const answer = await step(pass);
        pass.clock.now += ms;
        return answer;
    };

/**
 * A run over `script`, one entry a tick. Records each state `save` was handed, each status, and
 * the order the two came in with the ticks.
 */
function scripted(script: Scripted[], given: Partial<FundingRunInput> = {}) {
    const clock = { now: 1_000_000 };
    const saves: FundingRunState[] = [];
    const statuses: FundingRunStatus[] = [];
    const order: string[] = [];
    const handed: TickInput[] = [];
    const tick = async (
        input: TickInput,
        state: TickState,
    ): Promise<Result<TickOutcome, CashConversionError>> => {
        const step = script[handed.length];
        handed.push(input);
        order.push("tick");
        if (step === undefined) throw new Error("the script has no more ticks");
        try {
            const answer = await step({ input, state, clock });
            return answer instanceof Error ? err(answer) : ok(answer);
        } catch (cause) {
            // As the real tick does with what a hook threw.
            return err(normalizeError(cause, CashConversionError));
        }
    };
    const input: FundingRunInput = {
        chain: {} as FundingRunInput["chain"],
        codecs: {} as FundingRunInput["codecs"],
        signer: SIGNER,
        quote: POOL_QUOTE,
        network: NETWORK,
        transfer: "teleport",
        maxPsmRefusals: 3,
        maxProgramRejections: 3,
        tickTimeoutMs: 1_000,
        inclusionTimeoutMs: 1_000,
        now: () => clock.now,
        save: (state) => {
            order.push("save");
            saves.push(structuredClone(state));
        },
        tickEveryMs: 1,
        timeLimitMs: 900_000,
        maxTickGapMs: 30_000,
        onStatus: (status) => {
            order.push(status.type);
            statuses.push(status);
        },
        ...given,
    };
    const state = freshFundingRunState();
    return { input, state, tick, clock, saves, statuses, order, handed };
}

const failure = (message = "Asset Hub did not answer") => new CashConversionError(message);

/** The timeout a run ended with. */
async function timeoutOf(run: Promise<unknown>): Promise<FundingTimeoutError> {
    const error = unwrapErr(await attempt(() => run));
    if (!(error instanceof FundingTimeoutError)) throw error;
    return error;
}

describe("a run's loop", () => {
    it("ticks until a tick is settled, and ends with that tick's balances", async () => {
        const run = scripted([
            () => at("await-deposit"),
            seeingFunds(at("convert", 41_000_000_000n)),
            () => at("await-arrival"),
            () => at("done"),
            () => SETTLED,
        ]);
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({
            status: "settled",
            balances: SETTLED.balances,
        });
        expect(run.statuses.map((status) => status.type === "tick" && status.outcome.step)).toEqual(
            ["await-deposit", "convert", "await-arrival", "done", "done"],
        );
    });

    it("hands each tick the quote's figures and what the caller gave for the rest", async () => {
        const run = scripted([() => SETTLED], { quote: PSM_QUOTE, claimRegistered: true });
        await driveTicks(run.input, run.state, run.tick);
        const [tick] = run.handed;
        expect({
            route: tick?.route,
            terms: tick?.terms,
            target: tick?.target,
            slippageBps: tick?.slippageBps,
            network: tick?.network,
            transfer: tick?.transfer,
            signer: tick?.signer,
            claimRegistered: tick?.claimRegistered,
            maxPsmRefusals: tick?.maxPsmRefusals,
        }).toEqual({
            route: PSM_QUOTE.route,
            terms: PSM_QUOTE.sizing,
            target: PSM_QUOTE.target,
            slippageBps: PSM_QUOTE.slippageBps,
            network: NETWORK,
            transfer: "teleport",
            signer: SIGNER,
            claimRegistered: true,
            maxPsmRefusals: 3,
        });
    });

    it("ticks on the state the caller holds, which the ticks change in place", async () => {
        const run = scripted([
            ({ state }) => {
                state.attempts = 4;
                return SETTLED;
            },
        ]);
        await driveTicks(run.input, run.state, run.tick);
        expect(run.state.tick.attempts).toBe(4);
    });

    it("ends with a trap, a hold or an input error as the tick gave it", async () => {
        for (const ending of [
            new FundingTrappedError(9_000_000n, "0xfe", "0x01"),
            new FundingHeldError("the PSM is paused", "unavailable"),
            new CashConversionInputError("terms with fees in the asset are not this route's"),
        ]) {
            const run = scripted([() => ending]);
            await expect(driveTicks(run.input, run.state, run.tick)).rejects.toBe(ending);
            // Saved, and not reported as something a later tick mends.
            expect(run.order).toEqual(["tick", "save"]);
        }
    });

    it("ends with a shortfall once no submit is owed an answer", async () => {
        const short = new FundingShortfallError(9_000_000n, TARGET);
        const run = scripted([() => short]);
        await expect(driveTicks(run.input, run.state, run.tick)).rejects.toBe(short);
        expect(run.order).toEqual(["tick", "save"]);
    });

    it("goes on after a shortfall read on a block the chain can still discard", async () => {
        const short = new FundingShortfallError(9_000_000n, TARGET);
        const run = scripted([
            ({ state }) => {
                state.nonceAtSubmit = 7;
                return short;
            },
            // The block was discarded and the conversion went out again.
            () => at("await-arrival"),
            ({ state }) => {
                state.nonceAtSubmit = null;
                return SETTLED;
            },
        ]);
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.statuses[0]).toEqual({ type: "retry", error: short });
    });

    it("reports any other failure and ticks again", async () => {
        const failures = [
            failure(),
            new NoPoolPriceError("no pool quotes this amount"),
            new FundingPriceError("the pool's quote is under the target"),
        ];
        const run = scripted([...failures.map((error) => () => error), () => SETTLED]);
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.statuses.slice(0, 3)).toEqual(
            failures.map((error) => ({ type: "retry", error })),
        );
        expect(run.order.filter((entry) => entry === "save")).toHaveLength(4);
    });

    it("refuses a pace, a time limit or a gap that is not above zero, before it ticks", async () => {
        for (const name of ["tickEveryMs", "timeLimitMs", "maxTickGapMs"] as const) {
            for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
                const run = scripted([], { [name]: value });
                const error = unwrapErr(await runFunding(run.input, run.state));
                expect(isErrorOf(error, CashConversionInputError)).toBe(true);
                expect(error.message).toBe(`${name} of ${value} is not a time above zero`);
                expect(run.order).toEqual([]);
            }
        }
    });
});

describe("a run's worked time", () => {
    it("counts the gap before each tick once funds were seen, cut to the cap", async () => {
        const run = scripted([
            lasting(5_000, () => at("await-deposit")),
            lasting(5_000, () => at("await-deposit")),
            lasting(6_000, seeingFunds(at("convert", 41_000_000_000n))),
            // Longer than the cap: the process slept.
            lasting(100_000, () => at("await-arrival")),
            // A clock set back counts for nothing.
            lasting(-50_000, () => at("await-arrival")),
            lasting(7_000, () => at("await-arrival")),
            () => SETTLED,
        ]);
        await driveTicks(run.input, run.state, run.tick);
        expect(run.saves.map((saved) => saved.workedMs)).toEqual([
            0, 0, 0, 6_000, 36_000, 36_000, 43_000,
        ]);
        expect(run.saves.map((saved) => saved.lastTickAt)).toEqual([
            1_000_000, 1_005_000, 1_010_000, 1_016_000, 1_116_000, 1_066_000, 1_073_000,
        ]);
    });

    it("does not count a wait on the pool's price", async () => {
        const short = new FundingPriceError("the pool's quote is under the target");
        const run = scripted([
            lasting(6_000, seeingFunds(short)),
            lasting(6_000, () => short),
            // The price is back: from here the gaps count again.
            lasting(6_000, () => at("convert", 41_000_000_000n)),
            lasting(6_000, () => at("await-arrival")),
            () => SETTLED,
        ]);
        await driveTicks(run.input, run.state, run.tick);
        expect(run.saves.map((saved) => [saved.waitingOnPrice, saved.workedMs])).toEqual([
            [true, 0],
            [true, 0],
            [false, 0],
            [false, 6_000],
            [false, 12_000],
        ]);
    });

    it("reads a deposit the gate holds short on a pool route as a wait on the price", async () => {
        const waits = async (quote: FundingQuote, answer: TickOutcome) => {
            const run = scripted([seeingFunds(answer), () => SETTLED], { quote });
            await driveTicks(run.input, run.state, run.tick);
            return run.saves[0]?.waitingOnPrice;
        };
        expect(await waits(POOL_QUOTE, at("await-deposit", 40_000_000_000n))).toBe(true);
        // Nothing is on the account, the step is past the gate, or no pool prices the route.
        expect(await waits(POOL_QUOTE, at("await-deposit", 0n))).toBe(false);
        expect(await waits(POOL_QUOTE, at("convert", 41_000_000_000n))).toBe(false);
        expect(await waits(PSM_QUOTE, at("await-deposit", 10_000_000n))).toBe(false);
    });

    it("ends a wait on the price with any other failure, once funds were seen", async () => {
        const short = new FundingPriceError("the pool's quote is under the target");
        const run = scripted([seeingFunds(short), () => failure(), () => SETTLED]);
        await driveTicks(run.input, run.state, run.tick);
        expect(run.saves.map((saved) => saved.waitingOnPrice)).toEqual([true, false, false]);

        // Before funds are seen a failed read says nothing of the price.
        const waiting = scripted([() => at("await-deposit", 1n), () => failure(), () => SETTLED]);
        await driveTicks(waiting.input, waiting.state, waiting.tick);
        expect(waiting.saves.map((saved) => saved.waitingOnPrice)).toEqual([true, true, false]);
    });

    it("ends with a timeout once the worked time is over the limit, not at it", async () => {
        const run = scripted(
            [
                lasting(6_000, seeingFunds(at("convert", 41_000_000_000n))),
                lasting(6_000, () => at("await-arrival")),
                // Worked 12 s of 12 s allowed: not over.
                lasting(6_000, () => at("await-arrival")),
                () => at("await-arrival"),
            ],
            { timeLimitMs: 12_000 },
        );
        const error = await timeoutOf(driveTicks(run.input, run.state, run.tick));
        expect([error.name, error.workedMs, error.limitMs, error.step, error.cause]).toEqual([
            "FundingTimeoutError",
            18_000,
            12_000,
            "await-arrival",
            undefined,
        ]);
        expect(error.message).toBe(
            "funding timed out: 18000 ms worked of the 12000 allowed, at await-arrival",
        );
        // The state that says so was saved, and the last tick reported, before the run ended.
        expect(run.saves.at(-1)?.workedMs).toBe(18_000);
        expect(run.order.slice(-3)).toEqual(["tick", "save", "tick"]);
    });

    it("carries the failure of the last tick when it times out on one", async () => {
        const unanswered = failure();
        const run = scripted(
            [lasting(20_000, seeingFunds(at("convert", 41_000_000_000n))), () => unanswered],
            { timeLimitMs: 12_000 },
        );
        const error = await timeoutOf(driveTicks(run.input, run.state, run.tick));
        expect([error.step, error.cause]).toEqual([null, unanswered]);
        expect(error.message).toMatch(/and the last tick failed$/);
    });

    it("ends as the tick says when that tick ends the run past the limit", async () => {
        const settled = scripted(
            [lasting(20_000, seeingFunds(at("convert", 41_000_000_000n))), () => SETTLED],
            { timeLimitMs: 12_000 },
        );
        expect((await driveTicks(settled.input, settled.state, settled.tick)).status).toBe(
            "settled",
        );
        const trap = new FundingTrappedError(9_000_000n, "0xfe", "0x01");
        const trapped = scripted(
            [lasting(20_000, seeingFunds(at("convert", 41_000_000_000n))), () => trap],
            { timeLimitMs: 12_000 },
        );
        await expect(driveTicks(trapped.input, trapped.state, trapped.tick)).rejects.toBe(trap);
    });

    it("does not time out while it waits for the deposit or for the price", async () => {
        const short = new FundingPriceError("the pool's quote is under the target");
        const run = scripted(
            [
                lasting(20_000, () => at("await-deposit")),
                lasting(20_000, () => at("await-deposit")),
                lasting(20_000, seeingFunds(at("convert", 41_000_000_000n))),
                // Over the limit from here, and waiting on the price.
                lasting(20_000, () => short),
                () => short,
                () => SETTLED,
            ],
            { timeLimitMs: 12_000 },
        );
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.saves.map((saved) => saved.workedMs)).toEqual([0, 0, 0, 20_000, 20_000, 20_000]);
    });

    it("keeps the worked time of the state it resumes from", async () => {
        const run = scripted([() => at("await-arrival")], { timeLimitMs: 12_000 });
        const resumed: FundingRunState = {
            tick: { ...run.state.tick, fundsSeenAt: 900_000, xcmSubmitted: true },
            workedMs: 8_000,
            // An hour before the run's clock: the gap counts for the cap and no more.
            lastTickAt: run.clock.now - 3_600_000,
            waitingOnPrice: false,
        };
        const error = await timeoutOf(driveTicks(run.input, resumed, run.tick));
        expect(error.workedMs).toBe(38_000);
    });

    it("counts nothing for the first tick of a fresh state", async () => {
        const run = scripted([seeingFunds(at("await-arrival")), () => SETTLED]);
        run.state.tick.fundsSeenAt = 1;
        await driveTicks(run.input, run.state, run.tick);
        expect(run.saves[0]?.workedMs).toBe(0);
    });
});

describe("a run's saves", () => {
    it("saves after every tick, before it reports the tick", async () => {
        const run = scripted([() => at("await-deposit"), () => failure(), () => SETTLED]);
        await driveTicks(run.input, run.state, run.tick);
        expect(run.order).toEqual([
            "tick",
            "save",
            "tick",
            "tick",
            "save",
            "retry",
            "tick",
            "save",
            "tick",
        ]);
    });

    it("saves before a submit leaves, ahead of the caller's own hook", async () => {
        const run = scripted([
            async ({ input, state }) => {
                // As the tick does: the submit is on the state before the hook runs.
                state.nonceAtSubmit = 7;
                await input.onBeforeSubmit?.();
                run.order.push("broadcast");
                return at("convert", 41_000_000_000n);
            },
            () => SETTLED,
        ]);
        run.input.onBeforeSubmit = () => {
            run.order.push("hook");
        };
        await driveTicks(run.input, run.state, run.tick);
        expect(run.order.slice(0, 5)).toEqual(["tick", "save", "hook", "broadcast", "save"]);
        expect(run.saves[0]?.tick.nonceAtSubmit).toBe(7);
    });

    it("stops a submit whose save threw, and tries again", async () => {
        const full = new Error("the disk is full");
        let saves = 0;
        const run = scripted(
            [
                async ({ input }) => {
                    await input.onBeforeSubmit?.();
                    run.order.push("broadcast");
                    return at("convert", 41_000_000_000n);
                },
                () => SETTLED,
            ],
            {
                save: () => {
                    saves += 1;
                    if (saves === 1) throw full;
                },
                onBeforeSubmit: () => {
                    run.order.push("hook");
                },
            },
        );
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.order).toEqual(["tick", "retry", "tick", "tick"]);
        expect(run.statuses[0]?.type === "retry" && run.statuses[0].error.cause).toBe(full);
    });

    it("reports a save that threw after a tick, goes on and saves again", async () => {
        const full = new Error("the disk is full");
        let saves = 0;
        const run = scripted([() => at("await-deposit"), () => SETTLED], {
            save: () => {
                saves += 1;
                if (saves === 1) throw full;
            },
        });
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.order).toEqual(["tick", "unsaved", "tick", "tick", "tick"]);
        const [unsaved] = run.statuses;
        expect(unsaved?.type === "unsaved" && isErrorOf(unsaved.error, CashConversionError)).toBe(
            true,
        );
        expect(unsaved?.type === "unsaved" && unsaved.error.cause).toBe(full);
        expect(saves).toBe(2);
    });

    it("ends as the tick says when the save of that tick threw", async () => {
        const gone = new CashConversionError("the store is gone");
        const run = scripted([() => SETTLED], {
            save: () => {
                throw gone;
            },
        });
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.statuses[0]).toEqual({ type: "unsaved", error: gone });
    });
});

describe("a stopped run", () => {
    it("does not tick when it is stopped before it starts", async () => {
        const run = scripted([], { signal: AbortSignal.abort() });
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({ status: "stopped" });
        expect(run.order).toEqual([]);
    });

    it("ends the wait between two ticks at once", async () => {
        const stop = new AbortController();
        const run = scripted([() => at("await-deposit")], {
            signal: stop.signal,
            // Longer than the test may take: only the stop ends this wait.
            tickEveryMs: 600_000,
            onStatus: () => {
                setTimeout(() => stop.abort(), 5);
            },
        });
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({ status: "stopped" });
        expect(run.order).toEqual(["tick", "save"]);
    });

    it("lets a tick under way finish, saves and reports it, and ticks no more", async () => {
        const stop = new AbortController();
        const run = scripted(
            [
                () => {
                    stop.abort();
                    return at("await-arrival");
                },
            ],
            { signal: stop.signal },
        );
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({ status: "stopped" });
        expect(run.order).toEqual(["tick", "save", "tick"]);
    });

    it("ends as the tick says when the tick under way ends the run", async () => {
        const stop = new AbortController();
        const run = scripted(
            [
                () => {
                    stop.abort();
                    return SETTLED;
                },
            ],
            { signal: stop.signal },
        );
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
    });

    it("lets a submit leave while it is not stopped", async () => {
        const run = scripted([({ input }) => (input.maySubmit?.() ? SETTLED : failure())]);
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
    });

    it("sends nothing from a tick under way, and does not report the refusal as a failure", async () => {
        const stop = new AbortController();
        const run = scripted(
            [
                ({ input }) => {
                    stop.abort();
                    // As the tick does when the answer is no.
                    return input.maySubmit?.() === false
                        ? failure("pool swap not sent: the run was stopped during the tick")
                        : at("convert", 41_000_000_000n);
                },
            ],
            { signal: stop.signal },
        );
        run.state.tick.fundsSeenAt = 900_000;
        run.state.waitingOnPrice = true;
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({ status: "stopped" });
        expect(run.order).toEqual(["tick", "save"]);
        // The stopped tick got as far as the submit, which says nothing new of the price.
        expect(run.saves[0]?.waitingOnPrice).toBe(true);
    });
});

/** A chain whose every call rejects, as one behind a dead transport does. */
const offline: unknown = new Proxy(() => Promise.reject(new Error("offline")), {
    // Not a thenable: awaiting a part of the chain must not wait on it.
    get: (_chain, key) => (key === "then" ? undefined : offline),
});

/** The papi clients a run reads the network and the transfer from. */
function rawClients(opts: { genesis?: string; transfer?: CashTransfer | "none"; fail?: number }) {
    const asked: string[] = [];
    let failures = opts.fail ?? 0;
    const transfer = opts.transfer ?? "reserve";
    const runtime = {
        getUnsafeApi: () => ({
            constants: {
                System: { Version: async () => ({ apis: [["0x2609be83ac4468dc", 1]] }) },
            },
            apis: {
                TrustedQueryApi: {
                    is_trusted_teleporter: async () => ({
                        success: true,
                        value: transfer === "teleport",
                    }),
                    is_trusted_reserve: async () => ({
                        success: true,
                        value: transfer === "reserve",
                    }),
                },
            },
        }),
    };
    const chain = {
        individuality: peopleUnder(),
        raw: {
            assetHub: {
                ...runtime,
                getChainSpecData: async () => {
                    asked.push("chain spec");
                    if (failures > 0) {
                        failures -= 1;
                        throw new Error("the transport closed");
                    }
                    return { genesisHash: opts.genesis ?? STACK_GENESIS.paseo.AssetHub };
                },
            },
            individuality: runtime,
        },
    } as unknown as FundingRunInput["chain"];
    return { chain, asked };
}

describe("a run's first reads", () => {
    const unread = { network: undefined, transfer: undefined };

    it("reads the network and the transfer when it is given neither", async () => {
        const { chain, asked } = rawClients({ transfer: "reserve" });
        const run = scripted([() => SETTLED], { ...unread, chain });
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect([run.handed[0]?.network, run.handed[0]?.transfer]).toEqual([
            unwrapOk(await conversionNetwork(chain)),
            "reserve",
        ]);
        expect(asked).toEqual(["chain spec", "chain spec"]);
    });

    it("reads neither when it is given both", async () => {
        const run = scripted([() => SETTLED], { chain: offline as FundingRunInput["chain"] });
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.order).toEqual(["tick", "save", "tick"]);
    });

    it("reads the transfer alone when it is given the network", async () => {
        const { chain, asked } = rawClients({ transfer: "teleport", genesis: "0xdead" });
        const run = scripted([() => SETTLED], { chain, transfer: undefined });
        await driveTicks(run.input, run.state, run.tick);
        expect([run.handed[0]?.transfer, asked]).toEqual(["teleport", []]);
    });

    it("reports a read that failed and reads again before it ticks", async () => {
        const { chain, asked } = rawClients({ fail: 2 });
        const run = scripted([() => SETTLED], { ...unread, chain });
        expect((await driveTicks(run.input, run.state, run.tick)).status).toBe("settled");
        expect(run.order).toEqual(["retry", "retry", "tick", "save", "tick"]);
        expect(asked).toHaveLength(3);
    });

    it("ends when the chains answer that they cannot convert", async () => {
        const unknown = scripted([], { ...unread, chain: rawClients({ genesis: "0xdead" }).chain });
        const noStack = unwrapErr(await runFunding(unknown.input, unknown.state));
        expect(isErrorOf(noStack, StackDescriptorError)).toBe(true);

        const untrusted = scripted([], {
            ...unread,
            chain: rawClients({ transfer: "none" }).chain,
        });
        const noTransfer = unwrapErr(await runFunding(untrusted.input, untrusted.state));
        expect(isErrorOf(noTransfer, NoCashTransferError)).toBe(true);
        expect([unknown.order, untrusted.order]).toEqual([[], []]);
    });

    it("stops while its reads still fail", async () => {
        const stop = new AbortController();
        const { chain, asked } = rawClients({ fail: Number.POSITIVE_INFINITY });
        const run = scripted([], {
            ...unread,
            chain,
            signal: stop.signal,
            tickEveryMs: 600_000,
            onStatus: () => {
                setTimeout(() => stop.abort(), 5);
            },
        });
        expect(await driveTicks(run.input, run.state, run.tick)).toEqual({ status: "stopped" });
        // No read after the stop.
        expect(asked).toHaveLength(1);
    });
});

describe("runFunding", () => {
    it("drives the real tick: a tick the chains do not answer is saved, reported and tried again", async () => {
        const stop = new AbortController();
        const run = scripted([], {
            chain: offline as FundingRunInput["chain"],
            signal: stop.signal,
        });
        run.input.onStatus = (status) => {
            run.statuses.push(status);
            if (run.statuses.length === 2) stop.abort();
        };
        expect(unwrapOk(await runFunding(run.input, run.state))).toEqual({ status: "stopped" });
        expect(run.statuses.map((status) => status.type)).toEqual(["retry", "retry"]);
        expect(run.saves).toHaveLength(2);
        expect(run.saves[1]?.lastTickAt).toBe(run.clock.now);
    });

    it("ends with the tick's own input error", async () => {
        const run = scripted([], {
            chain: offline as FundingRunInput["chain"],
            signer: { publicKey: new Uint8Array(31) } as unknown as CommonSignerTxCreator,
        });
        const error = unwrapErr(await runFunding(run.input, run.state));
        expect(isErrorOf(error, CashConversionInputError)).toBe(true);
        expect(error.message).toBe("the signer's public key is 31 bytes, not an account id of 32");
        expect(run.saves).toHaveLength(1);
    });

    it("refuses a quote whose sizing is not its route's, as the tick does", async () => {
        const run = scripted([], {
            chain: offline as FundingRunInput["chain"],
            quote: { ...POOL_QUOTE, sizing: PSM_QUOTE.sizing },
        });
        const error = unwrapErr(await runFunding(run.input, run.state));
        expect(isErrorOf(error, CashConversionInputError)).toBe(true);
        expect(error.message).toBe("terms with fees in the asset are not this route's");
    });
});
