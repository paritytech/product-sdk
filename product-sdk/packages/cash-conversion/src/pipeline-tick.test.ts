// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Single ticks of the funding pipeline over a scripted Asset Hub and People. The scripted chain
// runs the program a tick submits: it charges the dispatch fee, fills the exchange at its own
// price, puts the result in flight to People, and can reject, drop, replace or trap it, so each
// test reads what the tick did from the chain's side as well as from its state.

import { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import { unwrapOk } from "@parity/result";
import { AccountId, InvalidTxError, getTypedCodecs } from "polkadot-api";
import { describe, expect, it } from "vitest";
import { type Location, NATIVE, assetHubLocal, isNative } from "./asset.js";
import {
    CashConversionError,
    CashConversionInputError,
    FundingHeldError,
    FundingShortfallError,
    FundingTrappedError,
} from "./errors.js";
import { destinationEarmark } from "./funding-program.js";
import {
    type ConversionFact,
    type FundingStep,
    type TickInput,
    type TickState,
    decideStep,
    exchangeFloor,
    freshTickState,
    tickOnce,
} from "./pipeline.js";
import type { ConversionRoute } from "./route.js";
import { type ConversionTerms, withHeadroom } from "./sizing.js";
import { conversionNetwork } from "./stack.js";
import { trapKey } from "./trap.js";

const NETWORK = unwrapOk(
    conversionNetwork({
        network: "paseo",
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1500 },
            { role: "People", genesisHash: "0xb", paraId: 1502 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 50000413 }],
        coinage: { chain: "People", instance: 0 },
    }),
);
const CASH = NETWORK.cash.location;
const CODECS = await getTypedCodecs(paseo_individuality);

const SETTLE = 5_000_000n; // 5 CASH at 6 decimals
const BUFFER = 100_000n;
const BUY = SETTLE + BUFFER;
const QUOTED = 1_281_000_000n; // native the pool quotes for BUY
const MAX_IN = (QUOTED * 10_200n) / 10_000n; // 2% over the quote
/** What a top-up asks for at a headroom of 1%. */
const ASK = withHeadroom(QUOTED, 100n);

// The scripted runtime's fee answers for the funding program.
const DISPATCH = 1_000n;
const LOCAL_FEE = 100n;
const DELIVERY = 0n;
const PAYFEES = LOCAL_FEE + DELIVERY; // the pool tier's allowance is exact
/** Native the funding program spends on itself. */
const OVERHEAD = DISPATCH + PAYFEES;
/** The sizing's fee native: exactly the funding program's own costs. */
const KEEP = OVERHEAD;
/** An over-funded account. */
const FUND = QUOTED + MAX_IN + KEEP;
const EARMARK = destinationEarmark(BUY, BUFFER);
const POOL: ConversionRoute = { tier: "pool" };
const NATIVE_TERMS: ConversionTerms = {
    feesIn: "native",
    remoteFeeBuffer: BUFFER,
    keepNativeForFees: KEEP,
};

/** The account on People, as the program names it and as People's events show it. */
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
const BENEFICIARY_SS58 = AccountId(42).dec(new Uint8Array(32).fill(7));
const FEE_RECEIVER_SS58 = AccountId(42).dec(new Uint8Array(32).fill(9));
const ACCOUNT = "5Account";

describe("decideStep", () => {
    const targets = { target: SETTLE, depositNeeded: QUOTED + KEEP };
    it("is done once the CASH reached People, and not one base unit sooner", () => {
        expect(decideStep({ deposit: 0n, cashOnPeople: SETTLE }, targets)).toBe("done");
        expect(decideStep({ deposit: 0n, cashOnPeople: SETTLE - 1n }, targets)).toBe(
            "await-deposit",
        );
    });
    it("converts once the deposit covers what the conversion needs, fees included, and not sooner", () => {
        expect(decideStep({ deposit: QUOTED + KEEP, cashOnPeople: 0n }, targets)).toBe("convert");
        expect(decideStep({ deposit: QUOTED + KEEP - 1n, cashOnPeople: 0n }, targets)).toBe(
            "await-deposit",
        );
    });
});

type Instruction = { type: string; value: never };
type Fungible = { id?: unknown; fun: { value: bigint } };
type ExecuteArgs = { message: { value: Instruction[] }; max_weight: unknown };

const instruction = (args: ExecuteArgs, type: string) =>
    args.message.value.find((i) => i.type === type)?.value as never;
const exchangeOf = (args: ExecuteArgs) =>
    instruction(args, "ExchangeAsset") as {
        give: { value: Fungible[] };
        want: Fungible[];
        maximal: boolean;
    };
type Transfer = { remote_fees: { value: { value: Fungible[] } }; remote_xcm: Instruction[] };
const transferOf = (args: ExecuteArgs) => instruction(args, "InitiateTransfer") as Transfer;

const incomplete = (index: number, error: string) => ({
    type: "Module",
    value: {
        type: "PolkadotXcm",
        value: {
            type: "LocalExecutionIncompleteWithError",
            value: { index, error: { type: error } },
        },
    },
});
const trapped = (amount: bigint | undefined) =>
    amount
        ? [
              {
                  type: "PolkadotXcm",
                  value: {
                      type: "AssetsTrapped",
                      value: {
                          assets: {
                              type: "V5",
                              value: [{ fun: { type: "Fungible", value: amount } }],
                          },
                      },
                  },
              },
          ]
        : [];
const fungible = (value: bigint) => ({ fun: { type: "Fungible", value } });
const toPeople = {
    type: "V5",
    value: {
        parents: 1,
        interior: { type: "X1", value: { type: "Parachain", value: NETWORK.people.paraId } },
    },
};
/** What the runtime forwards for `teleported` in the holding: the fee teleport, the asset teleport, then the remote program. */
const forwardedProgram = (transfer: Transfer, teleported: bigint) => {
    const earmark = transfer.remote_fees.value.value[0]!.fun.value;
    return {
        type: "V5",
        value: [
            { type: "ReceiveTeleportedAsset", value: [fungible(earmark)] },
            { type: "PayFees", value: { asset: fungible(earmark) } },
            { type: "ReceiveTeleportedAsset", value: [fungible(teleported - earmark)] },
            { type: "ClearOrigin" },
            ...transfer.remote_xcm,
            { type: "SetTopic", value: `0x${"00".repeat(32)}` },
        ],
    };
};

type BlockTag = "best" | "finalized";

/**
 * People's side: the dry run, where the teleported amounts less the fee reach the beneficiary or
 * the program fails with `error()`; the traps; and the account's CASH, read through `held`.
 */
const scriptedPeople = (opts: {
    fee: () => bigint;
    error: () => string | undefined;
    trap?: bigint;
    /** The CASH People's trap holds for the account, keyed as the chain keys it. */
    trapped?: () => bigint | null;
    held: (who: string, at: BlockTag) => Promise<bigint>;
}) => ({
    query: {
        PolkadotXcm: {
            AssetTraps: {
                getEntries: async () => {
                    const held = opts.trapped?.() ?? null;
                    if (held === null) return [];
                    return [
                        { keyArgs: [trapKey(CODECS, NETWORK, BENEFICIARY_HEX, held)], value: 1 },
                    ];
                },
            },
        },
        System: { Events: { getValue: async () => [] } },
        Assets: {
            Account: {
                getValue: async (asset: Location, who: string, options?: { at?: string }) => {
                    expect(asset).toEqual(NETWORK.cash.locationOnPeople);
                    const at = options?.at;
                    if (at !== "best" && at !== "finalized") throw new Error(`read at ${at}`);
                    return { balance: await opts.held(who, at) };
                },
            },
        },
    },
    apis: {
        DryRunApi: {
            dry_run_xcm: async (_origin: unknown, program: { value: Instruction[] }) => {
                const error = opts.error();
                if (error) {
                    return {
                        success: true,
                        value: {
                            execution_result: {
                                type: "Incomplete",
                                value: { used: {}, error: { index: 1, error: { type: error } } },
                            },
                            emitted_events: [],
                        },
                    };
                }
                const teleported = program.value
                    .filter((i) => i.type === "ReceiveTeleportedAsset")
                    .reduce((sum, i) => sum + (i.value as Fungible[])[0]!.fun.value, 0n);
                const fee = opts.fee();
                const deposited = (who: string, amount: bigint) => ({
                    type: "Assets",
                    value: { type: "Deposited", value: { who, amount } },
                });
                return {
                    success: true,
                    value: {
                        execution_result: { type: "Complete", value: { used: {} } },
                        emitted_events: [
                            deposited(BENEFICIARY_SS58, teleported - fee),
                            deposited(FEE_RECEIVER_SS58, fee),
                            ...trapped(opts.trap),
                        ],
                    },
                };
            },
        },
    },
});

/** The funding program's fee reads, scripted small. */
const xcmPaymentApi = {
    query_xcm_weight: async () => ({
        success: true,
        value: { ref_time: 1_000_000n, proof_size: 1_000n },
    }),
    query_weight_to_asset_fee: async () => ({ success: true, value: LOCAL_FEE }),
    query_delivery_fees: async () => ({
        success: true,
        value: { value: [{ fun: { type: "Fungible", value: DELIVERY } }] },
    }),
};

type Outcome = { ok: true; events?: unknown[] } | { ok: false; dispatchError: unknown };

/** An exchange's event with what it returned and the asset it returned it in. */
const swappedTo = (asset: unknown, amountOut: bigint) => ({
    type: "AssetConversion",
    value: {
        type: "SwapCreditExecuted",
        value: {
            amount_in: 0n,
            amount_out: amountOut,
            path: [
                [NATIVE, 0n],
                [asset, amountOut],
            ],
        },
    },
});
/** The exchange into CASH with what it returned. */
const swapped = (amountOut: bigint) => swappedTo(CASH, amountOut);
/** What People charges before a deposit fails: the trap holds that much less than was sent. */
const CHARGED_BEFORE_TRAP = 37n;
/** What became of a submit's watch: let go, and whether it got as far as reporting finality. */
type WatchLog = { open: boolean; finalityReported: boolean };
type Observer = {
    next: (event: unknown) => void;
    error: (error: unknown) => void;
    complete: () => void;
};
type LoseAnswer = "dropped" | "included";

/** The block every inclusion is reported in. */
const INCLUSION_BLOCK = 42;
const INCLUSION_HASH = "0xb10c";
/** What the finalized chain holds at INCLUSION_BLOCK's height until a landing is finalized. */
const OTHER_HASH = "0x07e4";

/**
 * polkadot-api's watch as the fakes script it. `land` runs the program on the chain, and its
 * outcome is reported in a best block one turn after the subscribe; finality follows a turn
 * later, on a watch still open. Without `land` the watch stays silent, as one whose answer is
 * lost; with `error` it fails as an invalid transaction does.
 */
function scriptedWatch(txHash: string, log: WatchLog, land?: () => Outcome, error?: Error) {
    const block = { hash: INCLUSION_HASH, number: INCLUSION_BLOCK, index: 1 };
    return {
        subscribe(observer: Observer) {
            log.open = true;
            queueMicrotask(() => {
                if (!log.open) return;
                if (error) return observer.error(error);
                observer.next({ type: "created", txHash });
                observer.next({ type: "broadcasted", txHash });
                if (!land) return;
                const outcome = land();
                observer.next({ type: "inBestBlock", txHash, events: [], block, ...outcome });
                queueMicrotask(() => {
                    if (!log.open) return;
                    log.finalityReported = true;
                    observer.next({ type: "finalized", txHash, events: [], block, ...outcome });
                    observer.complete();
                });
            });
            return {
                unsubscribe() {
                    log.open = false;
                },
            };
        },
    };
}

/**
 * Asset Hub's height and the account's nonce as the fakes script it. An inclusion raises the
 * nonce at the best block, and the finalized block follows at once, nonce, height and the block's
 * hash, unless finality is held, where `finalize` brings it up when the test says. Until then the
 * finalized height is one block short of INCLUSION_BLOCK; `finalize` takes it one past, where the
 * block's hash is on record, and a test that moves it there without `finalize` replaces the block
 * the program was in, since the finalized chain holds another hash there.
 */
function scriptedChain() {
    const nonce = { latest: 0, finalized: 0 };
    const tagOf = (options?: { at?: string }) => {
        const at = options?.at;
        if (at !== "best" && at !== "finalized") throw new Error(`read at ${String(at)}`);
        return at;
    };
    const chain = {
        nonce,
        finalizedBlock: INCLUSION_BLOCK - 1,
        finalityHeld: false,
        /** The hash the finalized chain holds at INCLUSION_BLOCK's height. */
        finalHash: OTHER_HASH,
        /** Every nonce, height and hash read, as `what@at`. */
        reads: [] as string[],
        raise() {
            nonce.latest += 1;
            if (!chain.finalityHeld) chain.finalize();
        },
        finalize() {
            nonce.finalized = nonce.latest;
            chain.finalizedBlock = INCLUSION_BLOCK + 1;
            chain.finalHash = INCLUSION_HASH;
        },
        BlockHash: {
            getValue: async (_height: number, options?: { at?: string }) => {
                const at = tagOf(options);
                chain.reads.push(`hash@${at}`);
                return at === "finalized" ? chain.finalHash : INCLUSION_HASH;
            },
        },
        AccountNonceApi: {
            account_nonce: async (_who: unknown, options?: { at?: string }) => {
                const at = tagOf(options);
                chain.reads.push(`nonce@${at}`);
                return at === "finalized" ? nonce.finalized : nonce.latest;
            },
        },
        Number: {
            getValue: async (options?: { at?: string }) => {
                const at = tagOf(options);
                chain.reads.push(`number@${at}`);
                return at === "finalized" ? chain.finalizedBlock : INCLUSION_BLOCK;
            },
        },
    };
    return chain;
}

/**
 * People as the fakes script it. The CASH in flight shows at the best block after `arrivalIn`
 * reads, one a tick. The finalized block shows what the best block shows, unless People's
 * finality is held: then an arrival stays out of it until `finalize`.
 */
function scriptedPeopleChain(state: { cashOnPeople: bigint; inFlight: bigint; arrivalIn: number }) {
    const people = {
        finalityHeld: false,
        /** Arrived at the best block, not final yet. */
        unfinal: 0n,
        /** Every People read, by block. */
        reads: [] as BlockTag[],
        finalize() {
            people.unfinal = 0n;
        },
        read: async (_who: string, at: BlockTag) => {
            people.reads.push(at);
            if (state.arrivalIn > 0 && --state.arrivalIn === 0) {
                state.cashOnPeople += state.inFlight;
                if (people.finalityHeld) people.unfinal += state.inFlight;
                state.inFlight = 0n;
            }
            return at === "finalized" ? state.cashOnPeople - people.unfinal : state.cashOnPeople;
        },
    };
    return people;
}

/** Scripted Asset Hub and People for the pool tier fed with the native. An arrival is counted in People reads, not wall-clock. */
function scriptedWorld(
    opts: {
        /** What People's execution takes from the arrival. */
        remoteFee?: bigint;
        /** Best People reads, one a tick, until the CASH in flight shows on People. */
        arrivalAfterReads?: number;
        /** Delay the funding program's native debit by N Asset Hub balance reads: a stale-read window. */
        staleDebitReads?: number;
        /** The pool gives no price for what an amount of native buys. */
        noPool?: boolean;
        /** Allow quotes after the transfer; a second run over the same account quotes again. */
        quoteAfterXcm?: boolean;
        /** The runtime rejects the first N submits at the send. */
        rejectSubmits?: number;
        /** The pool price at inclusion, when it differs from the price the quotes saw. */
        priceAtSubmitBps?: bigint;
        /** What People's dry run charges, when it differs from what the execution takes. */
        remoteFeeAtDryRun?: bigint;
        /** Asset Hub's dry run rejects the program at InitiateTransfer with this XCM error. */
        assetHubDryRunError?: string;
        /** People's dry run fails the forwarded program with this XCM error. */
        peopleDryRunError?: string;
        /** Native the Asset Hub dry run reports trapped. */
        trapOnAssetHub?: bigint;
        /** CASH the People dry run reports trapped. */
        trapOnPeople?: bigint;
        /** The program's deposit fails on People and the CASH sent, less a little the chain charged, sits in its trap. */
        trapOnLanding?: boolean;
        /** The submit's watch never answers: the program is dropped, or included on a chain that moves on without telling. */
        loseAnswer?: LoseAnswer;
        /** The first N submits are seen in a best block the chain then replaces. */
        replacedInclusions?: number;
        /** The submit fails validation instead of reaching a block. */
        invalidTx?: Error;
        /** The dispatch fee of a program, where it is not the same for every one. */
        dispatchFor?: (args: ExecuteArgs) => bigint;
    } = {},
) {
    const remoteFee = opts.remoteFee ?? 50_000n;
    const chain = scriptedChain();
    const state = {
        /** The pool's native price for CASH, in basis points of the sizing-time rate. */
        priceBps: 10_000n,
        nativeAh: 0n,
        cashOnPeople: 0n,
        inFlight: 0n,
        arrivalIn: 0,
        pendingDebit: 0n,
        debitIn: 0,
        /** Debits landed while Asset Hub's finality is held: the finalized block shows them not. */
        unfinalDebit: 0n,
        xcmLanded: false,
        /** What the last landed program took from the account and sent to People. */
        lastLanding: null as { debit: bigint; arrived: bigint } | null,
        priceAtSubmitBps: opts.priceAtSubmitBps,
        loseAnswer: (opts.loseAnswer ?? null) as LoseAnswer | null,
        /** The CASH People's trap holds for the account. */
        trapped: null as bigint | null,
        /** A dropped program, for the test to land when it chooses. */
        lost: null as (() => Outcome) | null,
        txs: [] as Array<{ call: string; args: ExecuteArgs; options: unknown; watch: WatchLog }>,
    };
    let rejectLeft = opts.rejectSubmits ?? 0;
    let replacedLeft = opts.replacedInclusions ?? 0;
    /** Native for `out` CASH at the current price. */
    const nativeFor = (out: bigint) => (((out * QUOTED) / BUY) * state.priceBps) / 10_000n;
    /** CASH `nativeIn` buys at the current price. */
    const cashFor = (nativeIn: bigint) => (((nativeIn * BUY) / QUOTED) * 10_000n) / state.priceBps;
    // The program as a dry run sees it: at the current price, without the debit, and without the
    // scripted rejection or the price move at inclusion, which only the real submit meets.
    const dryRunCall = (args: ExecuteArgs) => {
        const exchange = exchangeOf(args);
        const give = exchange.give.value[0]!.fun.value;
        const want = exchange.want[0]!.fun.value;
        const rejected = (index: number, error: string) => ({
            success: true,
            value: {
                execution_result: { success: false, value: { error: incomplete(index, error) } },
                emitted_events: [],
                forwarded_xcms: [],
            },
        });
        if (opts.assetHubDryRunError) return rejected(3, opts.assetHubDryRunError);
        const out = cashFor(give);
        if (out < want) return rejected(2, "NoDeal");
        return {
            success: true,
            value: {
                execution_result: { success: true, value: {} },
                emitted_events: trapped(opts.trapOnAssetHub),
                forwarded_xcms: [[toPeople, [forwardedProgram(transferOf(args), out)]]],
            },
        };
    };
    const people = scriptedPeopleChain(state);
    const peopleApi = scriptedPeople({
        fee: () => opts.remoteFeeAtDryRun ?? remoteFee,
        error: () => opts.peopleDryRunError,
        trap: opts.trapOnPeople,
        trapped: () => state.trapped,
        held: people.read,
    });
    // The program as the runtime runs it. The dispatch fee is charged whatever happens. On success
    // the withdrawn native leaves in full, the exchange fills at the pool rate and the result goes
    // in flight to People less the destination fee. A rejection rolls the program back and only
    // the dispatch fee is gone.
    const execute = (args: ExecuteArgs) => ({
        decodedCall: { type: "PolkadotXcm", value: { type: "execute", value: args } },
        getEstimatedFees: async () => opts.dispatchFor?.(args) ?? DISPATCH,
        createSubmitAndWatch: (_signer: unknown, options: unknown) => {
            const watch: WatchLog = { open: false, finalityReported: false };
            state.txs.push({ call: "convert", args, options, watch });
            const txHash = `0x${state.txs.length.toString(16).padStart(64, "0")}`;
            const withdraw = (instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value;
            const exchange = exchangeOf(args);
            const give = exchange.give.value[0]!.fun.value;
            const want = exchange.want[0]!.fun.value;
            const dispatch = opts.dispatchFor?.(args) ?? DISPATCH;
            const land = (): Outcome => {
                chain.raise();
                if (rejectLeft > 0) {
                    rejectLeft -= 1;
                    state.nativeAh -= dispatch;
                    return { ok: false, dispatchError: incomplete(3, "FeesNotMet") };
                }
                // The fee is charged first, and the program cannot withdraw what it took.
                if (withdraw + dispatch > state.nativeAh) {
                    state.nativeAh -= dispatch;
                    return { ok: false, dispatchError: incomplete(0, "FailedToTransactAsset") };
                }
                if (state.priceAtSubmitBps !== undefined) state.priceBps = state.priceAtSubmitBps;
                const out = cashFor(give);
                if (out < want) {
                    state.nativeAh -= dispatch;
                    return { ok: false, dispatchError: incomplete(2, "NoDeal") };
                }
                const debit = withdraw + dispatch;
                if (opts.staleDebitReads) {
                    state.pendingDebit += debit;
                    state.debitIn = opts.staleDebitReads;
                } else {
                    state.nativeAh -= debit;
                    if (chain.finalityHeld) state.unfinalDebit += debit;
                }
                if (opts.trapOnLanding) {
                    state.trapped = out - CHARGED_BEFORE_TRAP;
                } else {
                    state.inFlight = out - remoteFee;
                    state.arrivalIn = opts.arrivalAfterReads ?? 3;
                }
                state.xcmLanded = true;
                state.lastLanding = { debit, arrived: state.inFlight };
                return { ok: true, events: [swapped(out)] };
            };
            if (state.loseAnswer === "included") land();
            if (state.loseAnswer === "dropped") state.lost = land;
            if (replacedLeft > 0) {
                replacedLeft -= 1;
                state.lost = land;
                return scriptedWatch(txHash, watch, () => ({ ok: true }));
            }
            return scriptedWatch(
                txHash,
                watch,
                state.loseAnswer === null ? land : undefined,
                opts.invalidTx,
            );
        },
    });
    const api = {
        query: {
            System: {
                Number: chain.Number,
                BlockHash: chain.BlockHash,
                Account: {
                    getValue: async (_who: unknown, options?: { at?: string }) => {
                        if (state.debitIn > 0 && --state.debitIn === 0) {
                            state.nativeAh -= state.pendingDebit;
                            state.pendingDebit = 0n;
                        }
                        const unfinal = options?.at === "finalized" ? state.unfinalDebit : 0n;
                        return { data: { free: state.nativeAh + unfinal } };
                    },
                },
            },
        },
        apis: {
            AccountNonceApi: chain.AccountNonceApi,
            AssetConversionApi: {
                // Exact-out, both directions at the same rate.
                quote_price_tokens_for_exact_tokens: async (
                    give: Location,
                    _get: unknown,
                    out: bigint,
                ) => {
                    // The quote is never needed once the transfer is in flight.
                    if (!opts.quoteAfterXcm && state.xcmLanded) {
                        throw new Error("quote called after the transfer; should be lazy");
                    }
                    return isNative(give) ? nativeFor(out) : (out * BUY) / QUOTED;
                },
                // What `nativeIn` buys, at the same rate.
                quote_price_exact_tokens_for_tokens: async (
                    _give: unknown,
                    _get: unknown,
                    nativeIn: bigint,
                ) => (opts.noPool ? undefined : cashFor(nativeIn)),
            },
            DryRunApi: {
                dry_run_call: async (_origin: unknown, call: { value: { value: ExecuteArgs } }) =>
                    dryRunCall(call.value.value),
            },
            // The landing shortfall is driven by `remoteFee`, not by these.
            XcmPaymentApi: xcmPaymentApi,
        },
        tx: {
            PolkadotXcm: { execute },
        },
    };
    // Asset Hub final: the debits it held back show at the finalized block too.
    const finalizeChain = chain.finalize;
    chain.finalize = () => {
        finalizeChain();
        state.unfinalDebit = 0n;
    };
    return {
        state,
        chain,
        nonce: chain.nonce,
        people,
        peopleApi,
        api,
        /**
         * The chain discards the block the last program landed in, with held finality: the debit
         * and the arrival are undone on both chains, the nonce at the best block falls back, the
         * finalized height passes the block, and finality runs on from here.
         */
        discard() {
            const landing = state.lastLanding;
            if (landing === null) throw new Error("nothing landed");
            state.lastLanding = null;
            state.nativeAh += landing.debit;
            state.unfinalDebit = 0n;
            if (state.inFlight > 0n) {
                state.inFlight = 0n;
                state.arrivalIn = 0;
            } else {
                state.cashOnPeople -= landing.arrived;
                people.unfinal = 0n;
            }
            state.xcmLanded = false;
            chain.nonce.latest = chain.nonce.finalized;
            chain.finalizedBlock = INCLUSION_BLOCK + 1;
            chain.finalHash = OTHER_HASH;
            chain.finalityHeld = false;
        },
    };
}

type Driveable = {
    api: unknown;
    peopleApi: unknown;
    state: { txs: Array<{ call: string; watch: WatchLog }> };
};

/**
 * Drives `world` one tick at a time until done or `ticks` ticks. A tick that fails throws its
 * error, so a test reads the three that end a run by their class.
 */
async function drive(
    world: Driveable,
    ticks: number,
    state: TickState = freshTickState(),
    route: ConversionRoute = POOL,
    terms: ConversionTerms = NATIVE_TERMS,
    overrides: Partial<TickInput> = {},
) {
    const steps: FundingStep[] = [];
    let now = 1_000;
    for (let tick = 0; tick < ticks; tick += 1) {
        now += 1_000;
        const result = await tickOnce(
            {
                api: world.api as never,
                peopleApi: world.peopleApi as never,
                codecs: CODECS,
                network: NETWORK,
                route,
                transfer: "teleport",
                address: ACCOUNT,
                signer: {} as never,
                beneficiaryHex: BENEFICIARY_HEX,
                target: SETTLE,
                terms,
                slippageBps: 200n,
                maxPsmRefusals: 3,
                maxProgramRejections: 3,
                tickTimeoutMs: 1_000,
                inclusionTimeoutMs: 1_000,
                now: () => now,
                ...overrides,
            },
            state,
        );
        if (!result.ok) throw result.error;
        steps.push(result.value.step);
        if (result.value.step === "done") break;
    }
    return { steps, state, txs: world.state.txs.map((t) => t.call) };
}

describe("tickOnce", () => {
    it("turns a deposit into CASH on People one tick at a time: funding program, arrival, done", async () => {
        const world = scriptedWorld({ arrivalAfterReads: 2 });
        // Nothing has arrived: the tick waits and the clock has not started.
        const idle = await drive(world, 1);
        expect(idle.steps).toEqual(["await-deposit"]);
        expect(idle.state.fundsSeenAt).toBeNull();

        world.state.nativeAh = MAX_IN + KEEP;
        const run = await drive(world, 6, idle.state);
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true });
        // The clock started on the first tick that saw funds, and only then.
        expect(run.state.fundsSeenAt).toBe(2_000);
        expect(world.state.cashOnPeople).toBeGreaterThanOrEqual(SETTLE);
        // Nothing native is left behind: the account ends at zero by construction.
        expect(world.state.nativeAh).toBe(0n);
    });

    it("builds the funding program: exact fee allowances, the whole balance converted, measured weight declared", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = FUND; // a generous sender
        await drive(world, 1);
        const [tx] = world.state.txs;
        const args = tx!.args;
        // The withdrawal is the balance less the dispatch fee the account pays up front.
        expect((instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            FUND - DISPATCH,
        );
        // The fee allowance is exactly the measured local plus delivery fee.
        const payFees = instruction(args, "PayFees") as { asset: Fungible };
        expect(payFees.asset.fun.value).toBe(PAYFEES);
        // Everything the fees leave is given, however far past the quote for the target, and the
        // floor is the requirement itself.
        const exchange = exchangeOf(args);
        expect(exchange.give.value[0]!.fun.value).toBe(FUND - OVERHEAD);
        expect(exchange.give.value[0]!.fun.value).toBeGreaterThan(MAX_IN);
        expect(exchange.want[0]!.fun.value).toBe(BUY);
        expect(exchange.maximal).toBe(true);
        const transfer = instruction(args, "InitiateTransfer") as {
            destination: { interior: { value: { value: number } } };
            remote_fees: { value: { value: Fungible[] } };
            preserve_origin: boolean;
            remote_xcm: Array<{ type: string; value?: unknown }>;
        };
        expect(transfer.destination.interior.value.value).toBe(NETWORK.people.paraId);
        expect(transfer.remote_fees.value.value[0]!.fun.value).toBe(EARMARK);
        expect(transfer.preserve_origin).toBe(false);
        expect(transfer.remote_xcm.map((i) => i.type)).toEqual([
            "SetHints",
            "RefundSurplus",
            "DepositAsset",
        ]);
        const deposit = transfer.remote_xcm[2]!.value as {
            beneficiary: { interior: { value: { value: { id: string } } } };
        };
        expect(deposit.beneficiary.interior.value.value.id).toBe(BENEFICIARY_HEX);
        // The declared ceiling is exactly the weighed weight.
        expect(args.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        // Dispatched with the fee in the native: no fee asset is named.
        expect(tx!.options).toBeUndefined();
        expect(world.state.nativeAh).toBe(0n);
    });

    it("holds after its own submit while the debit is not yet visible, instead of converting again", async () => {
        const world = scriptedWorld({ staleDebitReads: 2 });
        world.state.nativeAh = MAX_IN + KEEP;
        const run = await drive(world, 3);
        // Ticks 2 and 3 still read the native as present: in flight, not "convert again".
        expect(run.steps).toEqual(["convert", "await-arrival", "await-arrival"]);
        expect(run.txs).toEqual(["convert"]);
    });

    it("prices the dispatch fee on the program it sends: a floor of another length is a dearer transaction, and the program is carved again", async () => {
        // The estimate prices a program whose floor is the target. Held to the pool's quote, the
        // floor is a larger figure, and this chain charges 7 more for it.
        const world = scriptedWorld({
            dispatchFor: (args) =>
                exchangeOf(args).want[0]!.fun.value > BUY ? DISPATCH + 7n : DISPATCH,
        });
        world.state.nativeAh = FUND;
        const run = await drive(world, 1, freshTickState(), POOL, NATIVE_TERMS, {
            quoteFloorBps: 100n,
        });
        expect(run.steps).toEqual(["convert"]);
        const [tx] = world.state.txs;
        expect(exchangeOf(tx!.args).want[0]!.fun.value).toBeGreaterThan(BUY);
        // The withdrawal leaves the fee the program is really charged, so it lands and empties
        // the account. Carved with the estimate's fee it would ask 7 more than is left.
        expect((instruction(tx!.args, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            FUND - DISPATCH - 7n,
        );
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true, rejections: 0 });
        expect(world.state.nativeAh).toBe(0n);
    });

    /** One tick with `overrides`, refused as the caller's own mistake before anything is read or kept. */
    async function refusedInput(
        overrides: Partial<TickInput>,
        route: ConversionRoute = POOL,
        terms: ConversionTerms = NATIVE_TERMS,
    ) {
        const world = scriptedWorld();
        world.state.nativeAh = FUND;
        const state = freshTickState();
        const error = await drive(world, 1, state, route, terms, overrides).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(CashConversionInputError);
        expect(world.people.reads).toEqual([]);
        expect(world.state.txs).toEqual([]);
        expect(state).toEqual(freshTickState());
        return (error as Error).message;
    }

    it("refuses a slippage or a quote floor that is not a share of a quote, and takes both ends of the range", async () => {
        for (const share of [-1n, 10_000n]) {
            expect(await refusedInput({ slippageBps: share })).toBe(
                `slippageBps of ${share} basis points is not between 0 and 9999`,
            );
            expect(await refusedInput({ quoteFloorBps: share })).toBe(
                `quoteFloorBps of ${share} basis points is not between 0 and 9999`,
            );
        }
        for (const share of [0n, 9_999n]) {
            const world = scriptedWorld();
            world.state.nativeAh = FUND;
            const run = await drive(world, 1, freshTickState(), POOL, NATIVE_TERMS, {
                slippageBps: share,
                quoteFloorBps: share,
            });
            expect(run.steps).toEqual(["convert"]);
        }
    });

    it("holds the run at the paid rejection the caller named, the same answer in a row, and not one sooner", async () => {
        for (const maxProgramRejections of [2, 3]) {
            // Every submit is refused at the send. Each costs the dispatch fee, and the headroom
            // the deposit was asked with keeps it clearing the gate.
            const world = scriptedWorld({ rejectSubmits: 5 });
            world.state.nativeAh = ASK + KEEP;
            const state = freshTickState();
            const attempt = () =>
                drive(world, 1, state, POOL, NATIVE_TERMS, { maxProgramRejections });
            for (let paid = 1; paid < maxProgramRejections; paid += 1) {
                await expect(attempt()).rejects.toThrow(/funding program dispatch rejected/);
                expect(state.rejections).toBe(paid);
            }
            const held = await attempt().catch((e: unknown) => e);
            expect(held).toBeInstanceOf(FundingHeldError);
            expect(held).toMatchObject({
                kind: "rejected",
                reason: "funding program: InitiateTransfer failed with FeesNotMet",
            });
            expect(world.state.txs).toHaveLength(maxProgramRejections);
            expect(world.state.nativeAh).toBe(ASK + KEEP - BigInt(maxProgramRejections) * DISPATCH);
        }
    });

    it("starts the count of paid rejections over at a different answer", async () => {
        const world = scriptedWorld({ rejectSubmits: 1 });
        world.state.nativeAh = ASK + KEEP;
        const state = freshTickState();
        const attempt = () =>
            drive(world, 1, state, POOL, NATIVE_TERMS, { maxProgramRejections: 2 });
        await expect(attempt()).rejects.toThrow(/InitiateTransfer failed with FeesNotMet/);
        expect(state.rejections).toBe(1);

        // The next is refused for another reason: the pool moves past the floor in its own block.
        world.state.priceAtSubmitBps = 10_600n;
        await expect(attempt()).rejects.toThrow(
            /funding program dispatch rejected: ExchangeAsset failed with NoDeal/,
        );
        expect(state).toMatchObject({
            rejections: 1,
            lastRejection: "ExchangeAsset failed with NoDeal",
        });

        // The same answer again is the second in a row, and holds the run.
        world.state.priceBps = 10_000n;
        const held = await attempt().catch((e: unknown) => e);
        expect(held).toBeInstanceOf(FundingHeldError);
        expect(held).toMatchObject({
            kind: "rejected",
            reason: "funding program: ExchangeAsset failed with NoDeal",
        });
        expect(world.state.txs).toHaveLength(3);
    });

    it("refuses a count that is not a whole number of at least one", async () => {
        for (const [name, count] of [
            ["maxPsmRefusals", 0],
            ["maxProgramRejections", 0],
            ["maxProgramRejections", 1.5],
            ["maxPsmRefusals", Number.POSITIVE_INFINITY],
            ["maxProgramRejections", Number.NaN],
        ] as const) {
            expect(await refusedInput({ [name]: count })).toBe(
                `${name} of ${count} is not a count of at least 1`,
            );
        }
    });

    it("refuses terms that are not the route's, whichever way round", async () => {
        const assetTerms: ConversionTerms = {
            feesIn: "asset",
            remoteFeeBuffer: BUFFER,
            quotedDeposit: FUND,
        };
        expect(await refusedInput({}, POOL, assetTerms)).toBe(
            "terms with fees in the asset are not this route's",
        );
        const usdt = assetHubLocal(1984);
        const paidInAnAsset: ConversionRoute[] = [
            { tier: "dotusd" },
            { tier: "psm", external: usdt, feeRate: 5_000 },
            { tier: "pool", external: usdt },
        ];
        for (const route of paidInAnAsset) {
            expect(await refusedInput({}, route, NATIVE_TERMS)).toBe(
                "terms with fees in the native are not this route's",
            );
        }
    });

    it("fails the tick, with nothing sent, when the pool gives no price for what the deposit converts", async () => {
        const world = scriptedWorld({ noPool: true });
        world.state.nativeAh = FUND;
        await expect(drive(world, 1)).rejects.toThrow(/no pool prices what the deposit converts/);
        expect(world.state.txs).toEqual([]);
        expect(world.state.nativeAh).toBe(FUND);
    });

    it("fails loudly on a shortfall, and a re-armed state can buy the deficit from a new deposit", async () => {
        // The destination fee rose between the dry run and the execution and eats past the buffer:
        // People lands short of the target.
        const world = scriptedWorld({
            remoteFee: BUFFER * 3n,
            remoteFeeAtDryRun: BUFFER,
            arrivalAfterReads: 1,
            quoteAfterXcm: true,
        });
        world.state.nativeAh = MAX_IN + KEEP;
        const state = freshTickState();
        await drive(world, 1, state); // the submit
        await expect(drive(world, 1, state)).rejects.toBeInstanceOf(FundingShortfallError);
        expect(world.state.cashOnPeople).toBeLessThan(SETTLE);

        // Latches released and more native sent: the deficit is bought and moved.
        Object.assign(state, freshTickState());
        world.state.nativeAh = MAX_IN + KEEP;
        const retry = await drive(world, 6, state);
        expect(retry.steps.at(-1)).toBe("done");
        expect(retry.txs).toEqual(["convert", "convert"]);
    });

    it("with the latch still held, a new deposit is never converted", async () => {
        const world = scriptedWorld({
            remoteFee: BUFFER * 3n,
            remoteFeeAtDryRun: BUFFER,
            arrivalAfterReads: 1,
        });
        world.state.nativeAh = MAX_IN + KEEP;
        const state = freshTickState();
        await drive(world, 1, state);
        await expect(drive(world, 1, state)).rejects.toBeInstanceOf(FundingShortfallError);

        world.state.nativeAh = MAX_IN + KEEP;
        await expect(drive(world, 1, state)).rejects.toBeInstanceOf(FundingShortfallError);
        expect(world.state.txs.map((t) => t.call)).toEqual(["convert"]);
    });

    it("finds the CASH the program left in People's trap, short of the amount sent by what the chain charged, and ends the run as trapped", async () => {
        const world = scriptedWorld({ trapOnLanding: true });
        world.state.nativeAh = MAX_IN + KEEP;
        const state = freshTickState();
        await drive(world, 1, state); // the submit
        // What went out, as the exchange reported it at inclusion, and what People charged.
        expect(state.sentToPeople).toBe(world.state.trapped! + CHARGED_BEFORE_TRAP);
        expect(state.peopleFeeCash).toBe(50_000n);
        const error = await drive(world, 1, state).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(FundingTrappedError);
        expect(error).toMatchObject({ amount: world.state.trapped, claimerHex: BENEFICIARY_HEX });
        expect((error as FundingTrappedError).key).toBe(
            trapKey(CODECS, NETWORK, BENEFICIARY_HEX, world.state.trapped!),
        );
        // Nothing converts again while the trap stands.
        expect(world.state.txs.map((t) => t.call)).toEqual(["convert"]);
    });

    it("names the failed instruction on a rejection, keeps the deposit native, and retries with fresh estimates", async () => {
        // The runtime refuses the send. The program rolls back whole and the account is only the
        // dispatch fee lighter, so a deposit asked with headroom still clears the gate next tick.
        const world = scriptedWorld({ rejectSubmits: 1 });
        world.state.nativeAh = ASK + KEEP;
        const state = freshTickState();
        await expect(drive(world, 1, state)).rejects.toThrow(
            /funding program dispatch rejected: InitiateTransfer failed with FeesNotMet/,
        );
        expect(world.state.nativeAh).toBe(ASK + KEEP - DISPATCH);
        // The answer is known, so no submit is owed one.
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: null });

        const retry = await drive(world, 1, state);
        expect(retry.steps).toEqual(["convert"]);
        expect(state).toMatchObject({ attempts: 2, xcmSubmitted: true });
        // Nothing is padded: the retry is priced afresh from the remaining balance, and the account
        // still ends at zero.
        const second = world.state.txs[1]!.args;
        const balance = ASK + KEEP - DISPATCH;
        expect((instruction(second, "PayFees") as { asset: Fungible }).asset.fun.value).toBe(
            PAYFEES,
        );
        expect((instruction(second, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            balance - DISPATCH,
        );
        expect(world.state.nativeAh).toBe(0n);
    });

    it("a program rejected at inclusion leaves the deposit native less the dispatch fee, and retries next tick", async () => {
        // The pool moves past the floor after every quote, inside the program's own block. The
        // floor refuses the short fill and the whole program rolls back.
        const world = scriptedWorld({ priceAtSubmitBps: 10_600n });
        world.state.nativeAh = ASK + KEEP;
        const state = freshTickState();
        const facts: ConversionFact[] = [];
        await expect(
            drive(world, 1, state, POOL, NATIVE_TERMS, {
                onConversion: (fact) => facts.push(fact),
            }),
        ).rejects.toThrow(/funding program dispatch rejected: ExchangeAsset failed with NoDeal/);
        expect(facts).toEqual([{ type: "prepared" }]);
        expect(world.state.nativeAh).toBe(ASK + KEEP - DISPATCH);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false });

        // Back at the sizing price, the next tick converts.
        world.state.priceAtSubmitBps = undefined;
        world.state.priceBps = 10_000n;
        const retry = await drive(world, 1, state);
        expect(retry.steps).toEqual(["convert"]);
        expect(state.xcmSubmitted).toBe(true);
        expect(world.state.nativeAh).toBe(0n);
    });
});

/** The pool world set to convert on its first tick. */
function funded(opts: Parameters<typeof scriptedWorld>[0] = {}) {
    const world = scriptedWorld({ arrivalAfterReads: 1, ...opts });
    world.state.nativeAh = MAX_IN + KEEP;
    return world;
}
const withOverrides = (
    world: Driveable,
    ticks: number,
    state: TickState,
    overrides: Partial<TickInput>,
) => drive(world, ticks, state, POOL, NATIVE_TERMS, overrides);
/** Drives one tick whose submit never hears back, bounded short, and expects the bound. */
async function lostTick(world: Driveable, state: TickState) {
    await expect(withOverrides(world, 1, state, { inclusionTimeoutMs: 20 })).rejects.toThrow(
        /funding program submit not in a block after 0.02s/,
    );
    expect(world.state.txs.at(-1)!.watch).toEqual({ open: false, finalityReported: false });
}

/** The pool world one tick in: the program is in a best block the chain has not finalized. */
async function includedUnfinalized(opts: Parameters<typeof scriptedWorld>[0] = {}) {
    const world = funded({ arrivalAfterReads: 4, ...opts });
    world.chain.finalityHeld = true;
    const state = freshTickState();
    expect((await drive(world, 1, state)).steps).toEqual(["convert"]);
    expect(state).toMatchObject({
        xcmSubmitted: true,
        nonceAtSubmit: 0,
        inclusionBlock: INCLUSION_BLOCK,
    });
    return { world, state };
}

describe("the submit, and the arrival on People", () => {
    it("resolves the submit at inclusion as prepared then converted, and lets the watch go before finality", async () => {
        const world = funded();
        const facts: ConversionFact[] = [];
        const reported: unknown[] = [];
        const run = await withOverrides(world, 3, freshTickState(), {
            onConversion: (fact) => facts.push(fact),
            onTx: (info) => reported.push(info),
        });
        expect(run.steps).toEqual(["convert", "done"]);
        const txHash = `0x${"1".padStart(64, "0")}`;
        expect(facts).toEqual([
            { type: "prepared" },
            { type: "converted", txHash, block: INCLUSION_BLOCK },
        ]);
        expect(reported).toEqual([{ txHash, block: INCLUSION_BLOCK }]);
        expect(run.state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        expect(world.state.txs.map((tx) => tx.watch)).toEqual([
            { open: false, finalityReported: false },
        ]);
        expect(world.nonce.latest).toBe(1);
    });

    it("is done at People's best block before either chain finalizes, and keeps the record of the submit until Asset Hub does", async () => {
        const world = funded({ arrivalAfterReads: 1 });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        const run = await drive(world, 2, state);
        expect(run.steps).toEqual(["convert", "done"]);
        // The finalized People block was never asked, and does not show the CASH yet.
        expect(world.people.reads).not.toContain("finalized");
        expect(await world.people.read(ACCOUNT, "finalized")).toBe(0n);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });

        // Done again once the chain is final, with the record let go.
        world.chain.finalize();
        expect((await drive(world, 1, state)).steps).toEqual(["done"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
    });

    it("sends again under the same nonce when the chain discards the block after done, and is done again on the new arrival", async () => {
        const world = funded({ arrivalAfterReads: 1, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        const sentAt: Array<number | null> = [];
        const onBeforeSubmit = () => {
            sentAt.push(state.nonceAtSubmit);
        };
        const first = await withOverrides(world, 2, state, { onBeforeSubmit });
        expect(first.steps).toEqual(["convert", "done"]);

        // The block is gone from both chains: the deposit is back, the CASH is not.
        world.discard();
        expect(world.state.nativeAh).toBe(MAX_IN + KEEP);
        expect(await world.people.read(ACCOUNT, "best")).toBe(0n);
        const again = await withOverrides(world, 3, state, { onBeforeSubmit });
        expect(again.steps).toEqual(["convert", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
        expect(sentAt).toEqual([0, 0]);
        expect(world.nonce.latest).toBe(1);
        expect(state).toMatchObject({ attempts: 2, nonceAtSubmit: null, inclusionBlock: null });
    });

    it("ends the run on a short arrival only once People's finalized block shows it", async () => {
        const world = funded({
            remoteFee: BUFFER * 3n,
            remoteFeeAtDryRun: BUFFER,
            arrivalAfterReads: 1,
        });
        world.people.finalityHeld = true;
        const state = freshTickState();
        const held = await drive(world, 3, state);
        expect(held.steps).toEqual(["convert", "await-arrival", "await-arrival"]);
        expect(world.state.cashOnPeople).toBeLessThan(SETTLE);
        expect(world.state.cashOnPeople).toBeGreaterThan(0n);

        world.people.finalize();
        await expect(drive(world, 1, state)).rejects.toBeInstanceOf(FundingShortfallError);
        expect(held.txs).toEqual(["convert"]);
    });

    it("records the nonce and the People balance before the submit leaves, and keeps them with the block it landed in", async () => {
        const world = funded();
        world.state.cashOnPeople = 3n;
        const state = freshTickState();
        const seen: TickState[] = [];
        await withOverrides(world, 1, state, {
            onBeforeSubmit: () => {
                seen.push({ ...state });
            },
        });
        // The program's figures are on record too: what the dry run received, the most a trap of
        // it could hold, and what People charged of it.
        expect(seen).toEqual([
            {
                ...freshTickState(),
                attempts: 1,
                fundsSeenAt: 2_000,
                nonceAtSubmit: 0,
                peopleAtXcm: 3n,
                sentToPeople: expect.any(BigInt),
                peopleFeeCash: expect.any(BigInt),
            },
        ]);
        expect(seen[0]!.sentToPeople!).toBeGreaterThan(seen[0]!.peopleFeeCash!);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            peopleAtXcm: 3n,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
    });

    it("fails on an invalid transaction with the chain's own error as the cause, leaving the submit owed an answer", async () => {
        const invalid = new InvalidTxError({ type: "Invalid", value: { type: "Stale" } });
        const world = funded({ invalidTx: invalid });
        const state = freshTickState();
        const error = await drive(world, 1, state).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CashConversionError);
        expect((error as Error).cause).toBe(invalid);
        expect(world.nonce.latest).toBe(0);
        expect(world.state.txs[0]!.watch.open).toBe(false);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: 0 });
    });

    it("sends again under the same nonce when a lost submit never landed", async () => {
        const world = funded({ loseAnswer: "dropped" });
        const state = freshTickState();
        const sentAt: Array<number | null> = [];
        const onBeforeSubmit = () => {
            sentAt.push(state.nonceAtSubmit);
        };
        await expect(
            withOverrides(world, 1, state, { inclusionTimeoutMs: 20, onBeforeSubmit }),
        ).rejects.toThrow(/funding program submit not in a block after 0.02s/);
        expect(world.state.txs[0]!.watch).toEqual({ open: false, finalityReported: false });
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: 0 });

        world.state.loseAnswer = null;
        const retry = await withOverrides(world, 3, state, { onBeforeSubmit });
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(retry.txs).toEqual(["convert", "convert"]);
        // Both went out under nonce 0, so at most one of them could ever be included.
        expect(sentAt).toEqual([0, 0]);
        expect(world.nonce.latest).toBe(1);
        expect(state).toMatchObject({ attempts: 2, xcmSubmitted: true });
    });

    it("takes a lost submit as landed when the nonce moved and the deposit is gone, and waits for the CASH", async () => {
        // The CASH has not reached People yet when the tick looks: the spent deposit is the tell.
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 2 });
        const state = freshTickState();
        // Two paid rejections came before the submit whose answer was lost.
        state.rejections = 2;
        state.lastRejection = "ExchangeAsset #1 failed with NoDeal";
        await lostTick(world, state);
        expect(world.nonce.latest).toBe(1);
        expect(world.state.nativeAh).toBe(0n);

        world.state.loseAnswer = null;
        const run = await drive(world, 3, state);
        expect(run.steps).toEqual(["await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        // Settled as landed, it clears the rejection count like a submit that heard its answer.
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: true,
            nonceAtSubmit: null,
            rejections: 0,
            lastRejection: null,
        });
    });

    it("retries a lost submit that failed at dispatch: the nonce moved and the deposit is still there", async () => {
        const world = funded({ loseAnswer: "included", rejectSubmits: 1 });
        world.state.nativeAh = ASK + KEEP;
        const state = freshTickState();
        await lostTick(world, state);
        expect(world.nonce.latest).toBe(1);
        expect(world.state.nativeAh).toBe(ASK + KEEP - DISPATCH);

        world.state.loseAnswer = null;
        const run = await drive(world, 3, state);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(run.txs).toEqual(["convert", "convert"]);
        expect(world.nonce.latest).toBe(2);
        expect(state).toMatchObject({ attempts: 2, xcmSubmitted: true });
    });

    it("does not send while a lost submit lands under the tick, and settles it as landed next tick", async () => {
        const world = funded({ loseAnswer: "dropped", quoteAfterXcm: true });
        const state = freshTickState();
        await lostTick(world, state);
        world.state.loseAnswer = null;

        // The dropped program lands between the tick's look at the nonce and its send.
        const nonceApi = world.api.apis.AccountNonceApi;
        const readNonce = nonceApi.account_nonce;
        let reads = 0;
        nonceApi.account_nonce = async (...args: Parameters<typeof readNonce>) => {
            if (++reads === 2) world.state.lost!();
            return readNonce(...args);
        };
        await expect(drive(world, 1, state)).rejects.toThrow(
            /funding program not sent: the nonce moved during the tick/,
        );
        expect(world.state.txs).toHaveLength(1);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: 0 });

        nonceApi.account_nonce = readNonce;
        const run = await drive(world, 2, state);
        expect(run.steps).toEqual(["done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: true });
    });

    it("sends the program again under the same nonce once the chain is final past a block that dropped it", async () => {
        const world = funded({ replacedInclusions: 1 });
        const state = freshTickState();
        const sentAt: Array<number | null> = [];
        const onBeforeSubmit = () => {
            sentAt.push(state.nonceAtSubmit);
        };
        const first = await withOverrides(world, 1, state, { onBeforeSubmit });
        expect(first.steps).toEqual(["convert"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
        // The chain kept nothing of it: the deposit is there and the nonce never moved.
        expect(world.state.nativeAh).toBe(MAX_IN + KEEP);
        expect(world.nonce).toEqual({ latest: 0, finalized: 0 });

        // Final past the block the program was seen in, holding another hash there: it was dropped.
        world.chain.finalizedBlock = INCLUSION_BLOCK + 1;
        const again = await withOverrides(world, 3, state, { onBeforeSubmit });
        expect(again.steps).toEqual(["convert", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
        expect(sentAt).toEqual([0, 0]);
        expect(world.nonce).toEqual({ latest: 1, finalized: 1 });
        expect(state).toMatchObject({
            attempts: 2,
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
    });

    it("waits without sending again while the finalized chain is short of the block the program was seen in", async () => {
        const { world, state } = await includedUnfinalized();
        world.chain.reads.length = 0;
        const waiting = await drive(world, 3, state);
        expect(waiting.steps).toEqual(["await-arrival", "await-arrival", "await-arrival"]);
        expect(waiting.txs).toEqual(["convert"]);
        expect(world.nonce).toEqual({ latest: 1, finalized: 0 });
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
            inclusionHash: INCLUSION_HASH,
        });
        // The height alone while the chain is short of the block.
        expect(world.chain.reads).toEqual(Array<string>(3).fill("number@finalized"));
    });

    it("does not judge the block while the finalized height is the block's own, whose hash only the next block records", async () => {
        const { world, state } = await includedUnfinalized();
        world.chain.finalizedBlock = INCLUSION_BLOCK;
        world.chain.reads.length = 0;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
        expect(world.chain.reads).toEqual(["number@finalized"]);
    });

    it("lets the record of the submit go once the finalized chain holds the block's hash, and reads finality no more", async () => {
        const { world, state } = await includedUnfinalized();
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        world.chain.finalize();
        world.chain.reads.length = 0;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
            inclusionHash: null,
        });
        expect(world.chain.reads).toEqual(["number@finalized", "hash@finalized"]);
        const rest = await drive(world, 3, state);
        expect(rest.steps).toEqual(["await-arrival", "done"]);
        expect(rest.txs).toEqual(["convert"]);
        expect(world.chain.reads).toEqual(["number@finalized", "hash@finalized"]);
    });

    it("takes the conversion as final from the block's hash although the nonce reset, as a reaped account's does", async () => {
        const { world, state } = await includedUnfinalized();
        // The conversion emptied the account and the chain reaped it: its nonce starts over.
        world.nonce.latest = 0;
        world.chain.finalize();
        expect(world.nonce).toEqual({ latest: 0, finalized: 0 });
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        const rest = await drive(world, 4, state);
        expect(rest.steps.at(-1)).toBe("done");
        expect(rest.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: true });
    });

    it("stays done after the CASH is taken off People while the program's block stands, and once it is final", async () => {
        const world = funded({ arrivalAfterReads: 1 });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);
        expect(state.arrived).toBe(true);

        // Claimed: People holds nothing of it any more.
        world.state.cashOnPeople = 0n;
        world.people.unfinal = 0n;
        expect((await drive(world, 1, state)).steps).toEqual(["done"]);
        expect(state).toMatchObject({ xcmSubmitted: true, nonceAtSubmit: 0 });

        world.chain.finalize();
        expect((await drive(world, 1, state)).steps).toEqual(["done"]);
        expect(state).toMatchObject({ xcmSubmitted: true, nonceAtSubmit: null, arrived: true });
        const later = await drive(world, 1, state);
        expect(later.steps).toEqual(["done"]);
        expect(later.txs).toEqual(["convert"]);
    });

    it("takes no shortfall from the dust a claim leaves on People, final there before Asset Hub is", async () => {
        const world = funded({ arrivalAfterReads: 1 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);

        // Claimed in whole claim units: what is left is under one, and People's finalized block
        // shows it while the program's block is not final yet.
        world.state.cashOnPeople = 4_321n;
        world.people.unfinal = 0n;
        expect(await world.people.read(ACCOUNT, "finalized")).toBe(4_321n);
        expect((await drive(world, 1, state)).steps).toEqual(["done"]);
        expect(state).toMatchObject({ xcmSubmitted: true, nonceAtSubmit: 0, arrived: true });

        world.chain.finalize();
        expect((await drive(world, 1, state)).steps).toEqual(["done"]);
        expect(state).toMatchObject({ nonceAtSubmit: null, arrived: true });
    });

    it("starts the arrival over for a program sent again after its block was dropped", async () => {
        const world = funded({ arrivalAfterReads: 2, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 3, state)).steps).toEqual(["convert", "await-arrival", "done"]);

        world.discard();
        const again = await drive(world, 3, state);
        expect(again.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
    });

    it("settles a lost answer as landed from the balances although the nonce reset, as a reaped account's does", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 4 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        await lostTick(world, state);
        // The program landed and reaped the account: its nonce starts over.
        world.nonce.latest = 0;
        world.state.loseAnswer = null;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
            inclusionHash: null,
        });
        expect(world.state.txs).toHaveLength(1);
    });

    it("takes a dropped program the chain re-included as landed, and does not send it twice", async () => {
        const { world, state } = await includedUnfinalized({
            replacedInclusions: 1,
            quoteAfterXcm: true,
        });
        // Final past the block it was seen in without it, and back in a later best block when the
        // tick looks.
        world.chain.finalizedBlock = INCLUSION_BLOCK + 1;
        world.state.lost!();
        expect(world.nonce).toEqual({ latest: 1, finalized: 0 });
        world.chain.reads.length = 0;
        const run = await drive(world, 1, state);
        expect(run.steps).toEqual(["await-arrival"]);
        expect(run.txs).toEqual(["convert"]);
        // The latch released on the finalized view, then taken again on the best one.
        expect(world.chain.reads).toEqual([
            "number@finalized",
            "hash@finalized",
            "nonce@best",
            "number@best",
        ]);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });

        world.chain.finalize();
        const rest = await drive(world, 4, state);
        expect(rest.steps).toEqual(["await-arrival", "await-arrival", "done"]);
        expect(rest.txs).toEqual(["convert"]);
    });

    it("does not send while a dropped program is re-included under the tick, and settles it as landed next tick", async () => {
        const { world, state } = await includedUnfinalized({
            replacedInclusions: 1,
            quoteAfterXcm: true,
        });
        world.chain.finalizedBlock = INCLUSION_BLOCK + 1;
        // The program is back in a best block between the tick's look at the nonce and its send:
        // the tick's second nonce read is the send's own.
        const nonceApi = world.api.apis.AccountNonceApi;
        const readNonce = nonceApi.account_nonce;
        let reads = 0;
        nonceApi.account_nonce = async (...args: Parameters<typeof readNonce>) => {
            if (++reads === 2) world.state.lost!();
            return readNonce(...args);
        };
        await expect(drive(world, 1, state)).rejects.toThrow(
            /funding program not sent: the nonce moved during the tick/,
        );
        expect(world.state.txs).toHaveLength(1);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: false,
            nonceAtSubmit: 0,
            inclusionBlock: null,
        });

        nonceApi.account_nonce = readNonce;
        const run = await drive(world, 1, state);
        expect(run.steps).toEqual(["await-arrival"]);
        expect(run.txs).toEqual(["convert"]);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
    });

    it("gives a lost submit settled as landed the best block to check finality against, and the same treatment", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 4 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        await lostTick(world, state);
        expect(world.nonce).toEqual({ latest: 1, finalized: 0 });

        world.state.loseAnswer = null;
        world.chain.reads.length = 0;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
        expect(world.chain.reads).toEqual(["nonce@best", "number@best"]);

        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });
        world.chain.finalize();
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        const rest = await drive(world, 2, state);
        expect(rest.steps).toEqual(["done"]);
        expect(rest.txs).toEqual(["convert"]);
    });

    it("takes a lost submit settled as landed as final from the reaped account on the finalized chain", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 4 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        await lostTick(world, state);
        // The program landed and reaped the account: its nonce starts over and nothing is left.
        world.nonce.latest = 0;
        world.state.nativeAh = 0n;
        world.state.loseAnswer = null;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({ nonceAtSubmit: 0, inclusionHash: null });

        world.chain.finalize();
        world.chain.reads.length = 0;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(world.chain.reads).toEqual(["number@finalized", "nonce@finalized"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        const rest = await drive(world, 2, state);
        expect(rest.steps).toEqual(["await-arrival", "done"]);
        expect(rest.txs).toEqual(["convert"]);
    });

    it("takes a lost submit settled as landed as final from the moved nonce when the program left the account standing, as on the tiers paid in an asset", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 4 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        await lostTick(world, state);
        // The program landed and left the account standing: its nonce moved, a little stayed.
        world.nonce.latest = 1;
        world.state.nativeAh = KEEP;
        world.state.loseAnswer = null;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({ nonceAtSubmit: 0, inclusionHash: null });

        world.chain.finalize();
        world.chain.reads.length = 0;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(world.chain.reads).toEqual(["number@finalized", "nonce@finalized"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        const rest = await drive(world, 2, state);
        expect(rest.steps).toEqual(["await-arrival", "done"]);
        expect(rest.txs).toEqual(["convert"]);
    });

    it("sends again under the same nonce when the block a lost submit was settled in is discarded before the arrival", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 3 });
        world.chain.finalityHeld = true;
        const state = freshTickState();
        const sentAt: Array<number | null> = [];
        const onBeforeSubmit = () => {
            sentAt.push(state.nonceAtSubmit);
        };
        await lostTick(world, state);
        world.state.loseAnswer = null;
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
        expect(state).toMatchObject({ nonceAtSubmit: 0, inclusionHash: null });

        // The block is gone and the chain is final past it: the deposit is back, nothing arrives.
        world.discard();
        expect(world.state.nativeAh).toBe(MAX_IN + KEEP);
        const again = await withOverrides(world, 5, state, { onBeforeSubmit });
        expect(again.steps).toEqual(["convert", "await-arrival", "await-arrival", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
        expect(sentAt).toEqual([0]);
        expect(state).toMatchObject({ attempts: 2, nonceAtSubmit: null, inclusionBlock: null });
    });

    it("sends again under the same nonce when the block a lost submit was settled in is discarded after done", async () => {
        const world = funded({ loseAnswer: "included", quoteAfterXcm: true, arrivalAfterReads: 2 });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        const sentAt: Array<number | null> = [];
        const onBeforeSubmit = () => {
            sentAt.push(state.nonceAtSubmit);
        };
        await lostTick(world, state);
        world.state.loseAnswer = null;
        expect((await drive(world, 2, state)).steps).toEqual(["await-arrival", "done"]);
        expect(state).toMatchObject({ nonceAtSubmit: 0, inclusionHash: null, arrived: true });

        // The block is gone from both chains: the deposit is back, the CASH is not.
        world.discard();
        expect(await world.people.read(ACCOUNT, "best")).toBe(0n);
        const again = await withOverrides(world, 4, state, { onBeforeSubmit });
        expect(again.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
        expect(sentAt).toEqual([0]);
        expect(state).toMatchObject({ attempts: 2, nonceAtSubmit: null, inclusionBlock: null });
    });

    it("with a claim registered, takes what the claim left of a program sent again as the arrival, never a shortfall", async () => {
        const world = funded({ arrivalAfterReads: 1, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);

        // Claimed, then the block discarded: the program goes out again under the claim.
        world.discard();
        const again = await withOverrides(world, 1, state, { claimRegistered: true });
        expect(again.steps).toEqual(["convert"]);
        expect(state).toMatchObject({ arrived: false, peopleAtXcm: 0n });

        // The new arrival lands and is claimed before the next tick: dust is all it left, at the
        // finalized block too.
        world.state.cashOnPeople = (world.state.cashOnPeople + world.state.inFlight) % 10_000n;
        world.state.inFlight = 0n;
        world.state.arrivalIn = 0;
        world.people.unfinal = 0n;
        expect(world.state.cashOnPeople).toBeGreaterThan(0n);
        await expect(drive(world, 1, { ...state })).rejects.toBeInstanceOf(FundingShortfallError);
        const run = await withOverrides(world, 1, state, { claimRegistered: true });
        expect(run.steps).toEqual(["done"]);
        expect(run.txs).toEqual(["convert", "convert"]);
        expect(state.arrived).toBe(true);
    });

    it("waits for a dearer program after the chain discards the block, taking neither the intact deposit as landed nor the old arrival as done", async () => {
        const world = funded({ arrivalAfterReads: 1, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);

        // The block is gone, and the pool moved past the headroom: the deposit is back and short.
        world.discard();
        world.state.priceBps = 10_300n;
        const held = await withOverrides(world, 3, state, { claimRegistered: true });
        expect(held.steps).toEqual(["await-deposit", "await-deposit", "await-deposit"]);
        expect(held.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ xcmSubmitted: false, arrived: false, nonceAtSubmit: 0 });

        // The price comes back: the program goes out again under the same nonce.
        world.state.priceBps = 10_000n;
        const again = await withOverrides(world, 3, state, { claimRegistered: true });
        expect(again.steps).toEqual(["convert", "done"]);
        expect(again.txs).toEqual(["convert", "convert"]);
    });

    it("is not done on a program the chain re-included after discarding its block until People shows the arrival again", async () => {
        const world = funded({ arrivalAfterReads: 1, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);

        // The block is gone, and the node put the program back into a later block before the tick
        // looked: the deposit is gone again, the arrival is on its way.
        const landing = world.state.lastLanding!;
        world.discard();
        world.chain.finalityHeld = true;
        world.state.nativeAh -= landing.debit;
        world.nonce.latest = 1;
        world.state.inFlight = landing.arrived;
        world.state.arrivalIn = 2;
        const run = await drive(world, 3, state);
        expect(run.steps).toEqual(["await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ xcmSubmitted: true, arrived: true, inclusionHash: null });
    });

    it("takes a block whose hash entry the chain has pruned as landed again, and final from the reaped account", async () => {
        const world = funded({ arrivalAfterReads: 1, quoteAfterXcm: true });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        expect((await drive(world, 2, state)).steps).toEqual(["convert", "done"]);

        // Claimed, and hours later: the chain keeps no hash for the block any more, the account
        // is reaped, and the finalized chain is long past.
        world.state.cashOnPeople = 4_321n;
        world.people.unfinal = 0n;
        world.state.nativeAh = 0n;
        world.nonce.latest = 0;
        world.chain.finalize();
        world.nonce.finalized = 0;
        world.chain.finalizedBlock = INCLUSION_BLOCK + 5_000;
        world.chain.finalHash = `0x${"0".repeat(64)}`;
        const first = await withOverrides(world, 1, state, { claimRegistered: true });
        expect(first.steps).toEqual(["done"]);
        expect(state).toMatchObject({ xcmSubmitted: true, nonceAtSubmit: 0, inclusionHash: null });
        const second = await withOverrides(world, 1, state, { claimRegistered: true });
        expect(second.steps).toEqual(["done"]);
        expect(second.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ nonceAtSubmit: null, inclusionBlock: null, arrived: true });
    });
});

type World = ReturnType<typeof scriptedWorld>;

describe("the dry run before the submit", () => {
    /** Drives one tick and expects it to stop before the submit with `reason`, nothing spent. */
    async function refuses(world: World, reason: RegExp, balance = ASK + KEEP) {
        world.state.nativeAh = balance;
        const state = freshTickState();
        const facts: ConversionFact[] = [];
        await expect(
            drive(world, 1, state, POOL, NATIVE_TERMS, {
                onConversion: (fact) => facts.push(fact),
            }),
        ).rejects.toThrow(reason);
        expect(facts).toEqual([]);
        expect(world.state.txs).toEqual([]);
        expect(world.state.nativeAh).toBe(balance); // no dispatch fee paid
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });
    }

    it("does not submit a program Asset Hub would reject, and names the failing instruction", async () => {
        await refuses(
            scriptedWorld({ assetHubDryRunError: "FeesNotMet" }),
            /not submitted: Asset Hub rejects the program: InitiateTransfer failed with FeesNotMet/,
        );
    });

    it("does not submit a program People would fail", async () => {
        await refuses(
            scriptedWorld({ peopleDryRunError: "TooExpensive" }),
            /not submitted: the forwarded program fails on People with TooExpensive/,
        );
    });

    it("does not submit when the destination fee would eat past the target", async () => {
        // The deposit carries 2% headroom and the dry run shows People taking three times the
        // buffer: what would land is short of the target, so nothing goes out and no shortfall is
        // ever created.
        await refuses(
            scriptedWorld({ remoteFee: BUFFER * 3n }),
            /not submitted: only \d+ of 5000000 underlying would reach the beneficiary on People/,
            MAX_IN + KEEP,
        );
    });

    it("does not submit a program that would trap assets on either chain", async () => {
        await refuses(
            scriptedWorld({ trapOnAssetHub: 7n }),
            /not submitted: the program would trap 7 on Asset Hub/,
        );
        await refuses(
            scriptedWorld({ trapOnPeople: 9n }),
            /not submitted: the program would trap 9 on People/,
        );
    });

    it("runs the final program as the account and hands People what Asset Hub forwards", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = ASK + KEEP;
        const seen: {
            origin?: unknown;
            call?: unknown;
            peopleOrigin?: unknown;
            program?: unknown;
        } = {};
        const assetHubDryRun = world.api.apis.DryRunApi;
        const dryRun = assetHubDryRun.dry_run_call;
        assetHubDryRun.dry_run_call = async (...args: Parameters<typeof dryRun>) => {
            // The fee estimate probes first; the last dry run before the submit is the final program.
            seen.origin = args[0];
            seen.call = args[1];
            return dryRun(...args);
        };
        const peopleDryRunApi = world.peopleApi.apis.DryRunApi;
        const peopleDryRun = peopleDryRunApi.dry_run_xcm;
        peopleDryRunApi.dry_run_xcm = async (...args: Parameters<typeof peopleDryRun>) => {
            seen.peopleOrigin = args[0];
            seen.program = args[1];
            return peopleDryRun(...args);
        };
        const run = await drive(world, 1);
        expect(run.steps).toEqual(["convert"]);
        expect(seen.origin).toEqual({ type: "system", value: { type: "Signed", value: ACCOUNT } });
        // The dry-run call is the submitted call.
        expect((seen.call as { value: { value: unknown } }).value.value).toBe(
            world.state.txs[0]!.args,
        );
        expect(seen.peopleOrigin).toEqual({
            type: "V5",
            value: {
                parents: 1,
                interior: {
                    type: "X1",
                    value: { type: "Parachain", value: NETWORK.assetHub.paraId },
                },
            },
        });
        expect((seen.program as { value: Instruction[] }).value[0]!.type).toBe(
            "ReceiveTeleportedAsset",
        );
    });
});

describe("the headroom survives a price move", () => {
    // A deposit sized to the exact gate would be stranded by any upward move if the gate asked the
    // headroom again. The ask carries it once and the gate checks the plain quote, so the deposit
    // clears as long as the move stays inside it.
    // The ask is the pool's quote with the headroom, and the fee native beside it: what
    // `sizeFunding` gives on this tier, which sizing.test.ts pins figure by figure.
    const deposit = (world: World) => {
        world.state.nativeAh = ASK + KEEP;
    };

    it("converts a deposit sized before the pool moved 0.8% against it, and still lands the target", async () => {
        const world = scriptedWorld({ arrivalAfterReads: 1 });
        deposit(world);
        world.state.priceBps = 10_080n;
        const run = await drive(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The floor is the requirement itself, not a slice of the expected fill.
        expect(exchangeOf(world.state.txs[0]!.args).want[0]!.fun.value).toBe(BUY);
        // At least the target reached People; the unused headroom became extra CASH.
        expect(world.state.cashOnPeople).toBeGreaterThanOrEqual(SETTLE);
    });

    it("still waits when the pool moved past the headroom: the deposit no longer buys the target", async () => {
        const world = scriptedWorld();
        deposit(world);
        world.state.priceBps = 10_150n;
        const run = await drive(world, 1);
        expect(run.steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toEqual([]);
    });

    it("waits without submitting when the pool moves past the floor between the gate and the submit", async () => {
        // The pool moves past the headroom right after the gate was judged. The quote for the
        // spend comes back under the floor, so the tick fails before submitting and no dispatch
        // fee is spent. The next tick re-reads the price and converts once it is back.
        const world = scriptedWorld();
        deposit(world);
        const state = freshTickState();
        const quotes = world.api.apis.AssetConversionApi;
        const quoteAtFlatPrice = quotes.quote_price_tokens_for_exact_tokens;
        quotes.quote_price_tokens_for_exact_tokens = async (
            ...args: Parameters<typeof quoteAtFlatPrice>
        ) => {
            const quoted = await quoteAtFlatPrice(...args);
            world.state.priceBps = 10_600n; // moves right after the gate was judged
            return quoted;
        };
        await expect(drive(world, 1, state)).rejects.toThrow(/below the target/);
        expect(world.state.txs).toEqual([]);
        expect(world.state.nativeAh).toBe(ASK + KEEP); // nothing spent
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });

        quotes.quote_price_tokens_for_exact_tokens = quoteAtFlatPrice;
        world.state.priceBps = 10_000n;
        const retry = await drive(world, 1, state);
        expect(retry.steps).toEqual(["convert"]);
        expect(state.xcmSubmitted).toBe(true);
    });
});

describe("an account held to the pool's quote", () => {
    // An account whose target is one claim unit, which bounds nothing: the exchange is held to a
    // share of the quote for what it converts instead.
    const TOKEN_TARGET = 10_000n;
    const heldTo = (quoteFloorBps: bigint) =>
        ({ target: TOKEN_TARGET, quoteFloorBps }) satisfies Partial<TickInput>;

    it("is the target, or the share of the quote when that is more", () => {
        expect(exchangeFloor(BUY, 10_000_000n, undefined)).toBe(BUY);
        expect(exchangeFloor(BUY, 10_000_000n, 200n)).toBe(9_800_000n);
        expect(exchangeFloor(BUY, 5_000_000n, 200n)).toBe(BUY);
        // Nothing that is not a share below the whole: the target alone.
        for (const bps of [-1n, 10_000n]) expect(exchangeFloor(BUY, 10_000_000n, bps)).toBe(BUY);
    });

    it("converts everything, with the floor that share below the quote for the spend", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = FUND;
        const run = await drive(world, 1, freshTickState(), POOL, NATIVE_TERMS, heldTo(200n));
        expect(run.steps).toEqual(["convert"]);
        const exchange = exchangeOf(world.state.txs[0]!.args);
        const spend = FUND - OVERHEAD;
        expect(exchange.give.value[0]!.fun.value).toBe(spend);
        const quoted = (spend * BUY) / QUOTED;
        expect(exchange.want[0]!.fun.value).toBe((quoted * 9_800n) / 10_000n);
    });

    it("lets a move past that share fail at inclusion, where the token target alone would fill", async () => {
        const held = scriptedWorld({ priceAtSubmitBps: 10_300n });
        held.state.nativeAh = FUND;
        await expect(
            drive(held, 1, freshTickState(), POOL, NATIVE_TERMS, heldTo(200n)),
        ).rejects.toThrow(/NoDeal/);
        // Rolled back whole: only the dispatch fee left the account.
        expect(held.state.nativeAh).toBe(FUND - DISPATCH);

        const unheld = scriptedWorld({ priceAtSubmitBps: 10_300n });
        unheld.state.nativeAh = FUND;
        const run = await drive(unheld, 1, freshTickState(), POOL, NATIVE_TERMS, {
            target: TOKEN_TARGET,
        });
        expect(run.steps).toEqual(["convert"]);
    });
});
