// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Single ticks of the funding pipeline over a scripted Asset Hub and People, one pair for each
// tier. A scripted chain runs the transaction a tick submits: it charges the dispatch fee,
// converts at its own price, puts the result in flight to People, and can reject it or leave it in
// People's trap. The chain of the tier fed with the native can also drop it or replace its block.
// So each test reads what the tick did from the chain's side as well as from its state.

import { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import { TxValidityError } from "@parity/product-sdk-tx";
import { unwrapOk } from "@parity/result";
import { AccountId, InvalidTxError, getTypedCodecs } from "polkadot-api";
import { describe, expect, it } from "vitest";
import {
    type Location,
    NATIVE,
    assetHubLocal,
    isNative,
    localAssetId,
    sameLocation,
} from "./asset.js";
import {
    CashConversionError,
    CashConversionInputError,
    FundingHeldError,
    FundingPriceError,
    FundingShortfallError,
    FundingTrappedError,
    NoPoolPriceError,
} from "./errors.js";
import {
    type Call,
    type PsmMintArgs,
    destinationEarmark,
    pricedAfterSpend,
    withFeeMargin,
} from "./funding-program.js";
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
import { psmMintOut, sizePsmMint } from "./psm-batch.js";
import type { ConversionRoute, PsmRoute } from "./route.js";
import {
    type ConversionTerms,
    assetDepositNeeded,
    psmDepositNeeded,
    withHeadroom,
} from "./sizing.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";
import { trapKey, trapScanSpan } from "./trap.js";

const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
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
const EXISTENTIAL_DEPOSIT = 100_000n;
const EARMARK = destinationEarmark(BUY, BUFFER);
const POOL: ConversionRoute = { tier: "pool" };
const NATIVE_TERMS: ConversionTerms = {
    feesIn: "native",
    remoteFeeBuffer: BUFFER,
    keepNativeForFees: KEEP,
};

// The tiers paid in the deposit asset. The scripted chain gives the same answers for USDt and for
// USDC.
const USDT = assetHubLocal(1984);
const USDC = assetHubLocal(1337);
/** A transaction's dispatch fee as it is charged in the asset: the pool's price for DISPATCH. */
const DISPATCH_ASSET = 7_000n;
/** The scripted runtime's answers for a program's own fees, in the asset. */
const LOCAL_ASSET = 90n;
const DELIVERY_ASSET = 10n;
const FEES_ASSET = LOCAL_ASSET + DELIVERY_ASSET;
/** The fee allowance a program carries: the measured fees and the margin it refunds. */
const ALLOWANCE = withFeeMargin(FEES_ASSET);
/** The asset's min_balance, which the account keeps through the conversion. */
const MIN_BALANCE = 70_000n;
/** Kept out of the conversion beside the dispatch fee: the min_balance and the fee allowance. */
const HELD_BACK = MIN_BALANCE + ALLOWANCE;
/**
 * What stays out of a conversion for the dispatch fee: the fee as priced, with its margin. A
 * charge at the priced fee leaves the margin on the account.
 */
const DISPATCH_KEPT = withFeeMargin(DISPATCH_ASSET);
const DISPATCH_MARGIN = DISPATCH_KEPT - DISPATCH_ASSET;
/** What a deposit is asked beyond what it converts: the min_balance and one cushion over every fee. */
const BEYOND_SPEND = MIN_BALANCE + withFeeMargin(DISPATCH_ASSET + LOCAL_ASSET + DELIVERY_ASSET);

// The PSM tier: the same target from a USDt deposit, at 0.5%.
const PSM: PsmRoute = { tier: "psm", external: USDT, feeRate: 5_000 };
/**
 * The USDt a top-up asks for: the mint that pays out the target, what stays out of the mint, and
 * one cushion over every fee. The dispatch fee's share of the cushion stays on the account, so a
 * deposit of this size mints what pays out the target and no more.
 */
const PSM_DEPOSIT = sizePsmMint(BUY, PSM).externalIn + BEYOND_SPEND;
/** What lands on People from a deposit of that size: the mint's payout less the destination fee. */
const PSM_LANDED = psmMintOut(PSM_DEPOSIT - DISPATCH_KEPT - HELD_BACK, PSM.feeRate) - BUFFER;
const PSM_TERMS: ConversionTerms = {
    feesIn: "asset",
    remoteFeeBuffer: BUFFER,
    quotedDeposit: PSM_DEPOSIT,
};

// The pool tier fed with an asset: the same target from a USDC deposit, through the USDC pool and
// then the CASH pool.
const ASSET_POOL: ConversionRoute = { tier: "pool", external: USDC };
/** The USDC its pool quotes for QUOTED native on the scripted chain. */
const ASSET_QUOTED = 1_300_000n;
/**
 * The USDC the scripted USDC pool holds: deep enough that no deposit here moves the price by a
 * whole unit of the delivery fee.
 */
const ASSET_RESERVE = 10n ** 15n;
/**
 * What the scripted runtime quotes for this tier's delivery. The estimate prices it after the
 * program's own exchange, rounded up, so on a pool this deep it carries one unit more:
 * DELIVERY_ASSET, which is what the program is charged.
 */
const DELIVERY_QUOTED = DELIVERY_ASSET - 1n;
/**
 * The USDC a top-up is sized at: the plain two-hop quote and what is asked beyond it. The
 * dispatch fee's share of the cushion stays on the account, so a deposit of this size exchanges
 * the quote and no more.
 */
const ASSET_DEPOSIT = ASSET_QUOTED + BEYOND_SPEND;
const ASSET_TERMS: ConversionTerms = {
    feesIn: "asset",
    remoteFeeBuffer: BUFFER,
    quotedDeposit: ASSET_DEPOSIT,
};

// The direct tier: the same target from a deposit of CASH itself, every fee in it.
const DIRECT: ConversionRoute = { tier: "direct" };
/** The program's dispatch fee as it is charged in CASH: the pool's price for DISPATCH. */
const DISPATCH_CASH = 4_000n;
/** CASH's min_balance on the scripted chain. */
const MIN_BALANCE_CASH = 1n;
const HELD_BACK_CASH = MIN_BALANCE_CASH + ALLOWANCE;
/** What stays out of a send for the dispatch fee: the fee as priced, with its margin. */
const DISPATCH_CASH_KEPT = withFeeMargin(DISPATCH_CASH);
const DISPATCH_CASH_MARGIN = DISPATCH_CASH_KEPT - DISPATCH_CASH;
/** What a deposit is asked beyond what it sends: the min_balance and one cushion over every fee. */
const BEYOND_SEND = MIN_BALANCE_CASH + withFeeMargin(DISPATCH_CASH + LOCAL_ASSET + DELIVERY_ASSET);
/**
 * The CASH a top-up is sized at: the target with its buffer, the min_balance and one cushion over
 * every fee. Nothing is exchanged, so there is no quote in it.
 */
const DIRECT_DEPOSIT = BUY + BEYOND_SEND;
const DIRECT_TERMS: ConversionTerms = {
    feesIn: "asset",
    remoteFeeBuffer: BUFFER,
    quotedDeposit: DIRECT_DEPOSIT,
};

/** The account on People, as the program names it and as People's events show it. */
const BENEFICIARY_HEX = `0x${"07".repeat(32)}`;
const BENEFICIARY_SS58 = AccountId(42).dec(new Uint8Array(32).fill(7));
const FEE_RECEIVER_SS58 = AccountId(42).dec(new Uint8Array(32).fill(9));
/** The account's key, as its signer carries it, and the address the tick works out from it. */
const ACCOUNT_KEY = new Uint8Array(32).fill(7);
const ACCOUNT = AccountId().dec(ACCOUNT_KEY);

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
    args.message.value.find((step) => step.type === type)?.value as never;
const exchangeOf = (args: ExecuteArgs) =>
    instruction(args, "ExchangeAsset") as {
        give: { value: Fungible[] };
        want: Fungible[];
        maximal: boolean;
    };
const withdrawOf = (args: ExecuteArgs) =>
    (instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value;
type Exchange = {
    give: { type: string; value: Fungible[] | { type: string; value: { id: unknown } } };
    want: Fungible[];
    maximal: boolean;
};
const exchangesOf = (args: ExecuteArgs) =>
    args.message.value
        .filter((step) => step.type === "ExchangeAsset")
        .map((step) => step.value as Exchange);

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
    /** The events of People's finalized block. */
    events?: () => unknown[];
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
        System: { Events: { getValue: async () => opts.events?.() ?? [] } },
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
                    .filter((step) => step.type === "ReceiveTeleportedAsset")
                    .reduce((sum, step) => sum + (step.value as Fungible[])[0]!.fun.value, 0n);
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

/** A swap as the inclusion's events show it: `amountIn` of `from` for `amountOut` of `to`. */
const swapEvent = (from: Location, amountIn: bigint, to: Location, amountOut: bigint) => ({
    type: "AssetConversion",
    value: {
        type: "SwapCreditExecuted",
        value: {
            amount_in: amountIn,
            amount_out: amountOut,
            path: [
                [from, amountIn],
                [to, amountOut],
            ],
        },
    },
});
/** The exchange into CASH with what it returned. */
const swapped = (amountOut: bigint) => swapEvent(NATIVE, 0n, CASH, amountOut);
/** What People charges before a deposit fails: the trap holds that much less than was sent. */
const CHARGED_BEFORE_TRAP = 37n;
/** What became of a submit's watch: let go, and whether it got as far as reporting finality. */
type WatchLog = { open: boolean; finalityReported: boolean };
type Observer = {
    next: (event: unknown) => void;
    error: (error: unknown) => void;
    complete?: () => void;
};
/** The mortality every submit names. */
const MORTALITY = { mortal: true, period: 20 };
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
                    observer.complete?.();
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
        /** Consumer references on the account: with any, the runtime keeps the existential deposit. */
        consumers: 0,
        /** The same at inclusion, when it differs from what the reads and the dry runs saw. */
        consumersAtSubmit: undefined as number | undefined,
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
        /** The events of People's finalized block. */
        peopleEvents: [] as unknown[],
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
    /** Whether the runtime lets the program withdraw: an account it keeps open is left its deposit. */
    const mayWithdraw = (withdraw: bigint, fee: bigint, consumers: number) =>
        consumers === 0 || state.nativeAh - fee - withdraw >= EXISTENTIAL_DEPOSIT;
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
        if (!mayWithdraw(withdrawOf(args), 0n, state.consumers)) {
            return rejected(0, "FailedToTransactAsset");
        }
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
        events: () => state.peopleEvents,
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
            const withdraw = withdrawOf(args);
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
                if (!mayWithdraw(withdraw, dispatch, state.consumersAtSubmit ?? state.consumers)) {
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
                        const free = state.nativeAh + unfinal;
                        return {
                            consumers: state.consumers,
                            providers: free > 0n ? 1 : 0,
                            data: { free, reserved: 0n, frozen: 0n },
                        };
                    },
                },
            },
        },
        constants: { Balances: { ExistentialDeposit: async () => EXISTENTIAL_DEPOSIT } },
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

type PsmRefusal =
    | "MintingStopped"
    | "AllSwapsStopped"
    | "ExceedsMaxPsmDebt"
    | "FeeTooHigh"
    | "BelowMinimumSwap"
    | "AmountTooSmallAfterConversion";

const isCash = (asset: Fungible) => sameLocation(asset.id as Location, CASH);
const isUsdt = (asset: Fungible) => sameLocation(asset.id as Location, USDT);
const MINTED = { type: "Psm", value: { type: "Minted", value: {} } };

/**
 * Scripted Asset Hub and People for the PSM tier. The account holds USDt and nothing else: a read
 * of its native or an exact-in quote throws, so a tick that touches the pool tier's reads fails
 * the test. The default destination fee is the buffer exactly, so what lands is what the mint paid
 * out less the buffer. The program's fees charge exactly the measured figures in USDt and the rest
 * of the allowance comes back to the account. Of pallet-assets, what the batch depends on is
 * modelled: an account left below min_balance by the mint or by the withdrawal is reaped, and the
 * program then fails to withdraw or to deposit.
 */
function scriptedPsmWorld(
    opts: {
        remoteFee?: bigint;
        arrivalAfterReads?: number;
        /** The PSM refuses the mint with this error, at the dry run and at inclusion alike. */
        refuse?: PsmRefusal;
        /** The dry run passes anyway, so the refusal is met at inclusion. */
        refuseAtInclusion?: boolean;
        /** The batch's deposit fails on People and the CASH sent, less a little the chain charged, sits in its trap. */
        trapOnLanding?: boolean;
        /** The dispatch fee of a batch in the native, where it is not the same for every one. */
        dispatchFor?: (mint: PsmMintArgs) => bigint;
        /** The batch is included and the submit's watch never says so. */
        loseAnswer?: boolean;
    } = {},
) {
    const remoteFee = opts.remoteFee ?? BUFFER;
    const chain = scriptedChain();
    const state = {
        /** What the pool charges in USDt for DISPATCH of the native; raise it to move the native under a quote. */
        dispatchUsdt: DISPATCH_ASSET,
        /** Reads of the asset's details: the first of a fee estimate's reads. */
        assetReads: 0,
        /** The mint of every batch whose dispatch fee was priced, in order. */
        priced: [] as bigint[],
        /** The CASH People's trap holds for the account. */
        trapped: null as bigint | null,
        usdtAh: 0n,
        cashOnPeople: 0n,
        inFlight: 0n,
        arrivalIn: 0,
        /** Lifted by the tests, as an operator raising the ceiling would. */
        refuse: (opts.refuse ?? null) as PsmRefusal | null,
        /** Asset Hub's dry run does not answer while set: a transport error, not a refusal. */
        dryRunDown: false,
        peopleError: undefined as string | undefined,
        /** Asset Hub fails the program at its send with this XCM error, once the PSM took the mint. */
        programError: undefined as string | undefined,
        txs: [] as Array<{
            call: string;
            mint: PsmMintArgs;
            args: ExecuteArgs;
            options: unknown;
            watch: WatchLog;
        }>,
    };
    const psmError = (variant: PsmRefusal) => ({
        type: "Module",
        value: { type: "Psm", value: { type: variant } },
    });
    const balanceLow = { type: "Module", value: { type: "Assets", value: { type: "BalanceLow" } } };
    const unwrap = (call: Call) => {
        if (call.type !== "Utility" || call.value.type !== "batch_all") {
            throw new Error(`expected Utility.batch_all, got ${call.type}.${call.value.type}`);
        }
        const [mint, execute] = (call.value.value as { calls: Call[] }).calls;
        return {
            mint: mint!.value.value as PsmMintArgs,
            args: execute!.value.value as ExecuteArgs,
        };
    };
    // The batch as the runtime runs it: the mint pays out the USDt less the PSM's fee and leaves
    // the rest on the account; the program withdraws the minted CASH and the fee allowance in
    // USDt, moves the allowance to the fees register, sends the CASH and deposits what the fees
    // did not spend back on the account.
    const run = (mint: PsmMintArgs, args: ExecuteArgs, atDryRun: boolean) => {
        if (state.refuse && !(atDryRun && opts.refuseAtInclusion)) {
            return { error: psmError(state.refuse) };
        }
        if (state.programError) return { error: incomplete(2, state.programError) };
        if (mint.external_amount > state.usdtAh) return { error: balanceLow };
        let usdt = state.usdtAh - mint.external_amount;
        // A mint that leaves the account below min_balance reaps it and sweeps the remainder:
        // there is no USDt left for the program to withdraw.
        if (usdt < MIN_BALANCE) return { error: incomplete(0, "FailedToTransactAsset") };
        const withdrawn = instruction(args, "WithdrawAsset") as Fungible[];
        const withdrawnCash = withdrawn.find(isCash)?.fun.value ?? 0n;
        const withdrawnUsdt = withdrawn.find(isUsdt)?.fun.value ?? 0n;
        if (withdrawnCash > psmMintOut(mint.external_amount, PSM.feeRate) || withdrawnUsdt > usdt) {
            return { error: incomplete(0, "FailedToTransactAsset") };
        }
        usdt -= withdrawnUsdt;
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        if (!isUsdt(payFees) || payFees.fun.value > withdrawnUsdt) {
            return { error: incomplete(1, "NotHoldingFees") };
        }
        if (payFees.fun.value < FEES_ASSET) return { error: incomplete(2, "NotHoldingFees") };
        // A withdrawal that leaves the account under min_balance reaps it and takes the rest
        // into the holding. The refund, that rest with it, revives the account only at
        // min_balance.
        const refund = usdt + payFees.fun.value - FEES_ASSET;
        if (usdt < MIN_BALANCE && refund < MIN_BALANCE) {
            return { error: incomplete(4, "FailedToTransactAsset") };
        }
        return { teleported: withdrawnCash, usdtLeft: refund };
    };
    const dryRunCall = (call: Call) => {
        if (state.dryRunDown) throw new Error("connection dropped");
        const { mint, args } = unwrap(call);
        const outcome = run(mint, args, true);
        if ("error" in outcome) {
            return {
                success: true,
                value: {
                    execution_result: { success: false, value: { error: outcome.error } },
                    emitted_events: [],
                    forwarded_xcms: [],
                },
            };
        }
        return {
            success: true,
            value: {
                execution_result: { success: true, value: {} },
                emitted_events: [],
                forwarded_xcms: [
                    [toPeople, [forwardedProgram(transferOf(args), outcome.teleported)]],
                ],
            },
        };
    };
    /** What the pool charges in USDt for `native`, at the rate the tests move. */
    const usdtFor = (native: bigint) => (native * state.dispatchUsdt) / DISPATCH;
    const batchAll = ({ calls }: { calls: Call[] }) => {
        const call: Call = { type: "Utility", value: { type: "batch_all", value: { calls } } };
        const { mint, args } = unwrap(call);
        const dispatch = opts.dispatchFor?.(mint) ?? DISPATCH;
        return {
            decodedCall: call,
            getEstimatedFees: async () => {
                state.priced.push(mint.external_amount);
                return dispatch;
            },
            createSubmitAndWatch: (_signer: unknown, options: unknown) => {
                const watch: WatchLog = { open: false, finalityReported: false };
                state.txs.push({ call: "convert", mint, args, options, watch });
                const txHash = `0x${state.txs.length.toString(16).padStart(64, "0")}`;
                const land = (): Outcome => {
                    chain.raise();
                    // The dispatch fee is charged in USDt before anything runs.
                    const charged = usdtFor(dispatch);
                    state.usdtAh -= charged;
                    const outcome = run(mint, args, false);
                    if ("error" in outcome) return { ok: false, dispatchError: outcome.error };
                    state.usdtAh = outcome.usdtLeft;
                    if (opts.trapOnLanding) {
                        state.trapped = outcome.teleported - CHARGED_BEFORE_TRAP;
                    } else {
                        state.inFlight = outcome.teleported - remoteFee;
                        state.arrivalIn = opts.arrivalAfterReads ?? 3;
                    }
                    // The dispatch fee's swap to the native, then the mint.
                    return {
                        ok: true,
                        events: [swapEvent(USDT, charged, NATIVE, dispatch), MINTED],
                    };
                };
                if (opts.loseAnswer) {
                    land();
                    return scriptedWatch(txHash, watch);
                }
                return scriptedWatch(txHash, watch, land);
            },
        };
    };
    const usdtOnly = (id: number, options?: { at?: string }) => {
        if (id !== localAssetId(USDT)) throw new Error(`asset ${id} read on the psm tier`);
        if (options?.at !== "best" && options?.at !== "finalized") {
            throw new Error(`read at ${String(options?.at)}`);
        }
    };
    const api = {
        query: {
            System: {
                Number: chain.Number,
                BlockHash: chain.BlockHash,
                Account: {
                    getValue: async () => {
                        throw new Error("native read on the psm tier");
                    },
                },
            },
            Assets: {
                Asset: {
                    getValue: async (id: number, options?: { at?: string }) => {
                        usdtOnly(id, options);
                        state.assetReads += 1;
                        return { min_balance: MIN_BALANCE };
                    },
                },
                Account: {
                    getValue: async (id: number, _who: string, options?: { at?: string }) => {
                        usdtOnly(id, options);
                        return state.usdtAh === 0n ? undefined : { balance: state.usdtAh };
                    },
                },
            },
        },
        apis: {
            AccountNonceApi: chain.AccountNonceApi,
            AssetConversionApi: {
                // The one pool read the tier makes: the dispatch fee priced in USDt.
                quote_price_tokens_for_exact_tokens: async (
                    give: unknown,
                    get: unknown,
                    out: bigint,
                ) => {
                    expect([give, get]).toEqual([USDT, NATIVE]);
                    return usdtFor(out);
                },
                quote_price_exact_tokens_for_tokens: async () => {
                    throw new Error("exact-in quote on the psm tier");
                },
            },
            DryRunApi: { dry_run_call: async (_origin: unknown, call: Call) => dryRunCall(call) },
            // The program's own fees, priced in USDt and nothing else.
            XcmPaymentApi: {
                query_xcm_weight: xcmPaymentApi.query_xcm_weight,
                query_weight_to_asset_fee: async (_weight: unknown, asset: unknown) => {
                    expect(asset).toEqual({ type: "V5", value: USDT });
                    return { success: true, value: LOCAL_ASSET };
                },
                query_delivery_fees: async (_dest: unknown, _message: unknown, asset: unknown) => {
                    expect(asset).toEqual({ type: "V5", value: USDT });
                    return {
                        success: true,
                        value: { value: [{ fun: { type: "Fungible", value: DELIVERY_ASSET } }] },
                    };
                },
            },
        },
        tx: {
            Psm: {
                mint: (args: PsmMintArgs) => ({
                    decodedCall: { type: "Psm", value: { type: "mint", value: args } },
                }),
            },
            PolkadotXcm: {
                execute: (args: ExecuteArgs) => ({
                    decodedCall: { type: "PolkadotXcm", value: { type: "execute", value: args } },
                }),
            },
            Utility: { batch_all: batchAll },
        },
    };
    const people = scriptedPeopleChain(state);
    const peopleApi = scriptedPeople({
        fee: () => remoteFee,
        error: () => state.peopleError,
        trapped: () => state.trapped,
        held: people.read,
    });
    return { state, chain, nonce: chain.nonce, people, peopleApi, api };
}

/** The PSM world holding the deposit the top-up asked for. */
function fundedPsm(opts: Parameters<typeof scriptedPsmWorld>[0] = {}) {
    const world = scriptedPsmWorld(opts);
    world.state.usdtAh = PSM_DEPOSIT;
    return world;
}

/**
 * Scripted Asset Hub and People for the pool tier fed with an asset. The account holds the asset
 * and nothing else: a read of its native throws. Two pools at scripted rates, the asset's to the
 * native and the native's to CASH. The program's fees charge exactly the measured figures in the
 * asset and the rest of the allowance comes back to the account. A withdrawal that leaves the
 * account under min_balance takes the rest with it into the holding, and the account is gone
 * until a deposit of min_balance revives it.
 */
function scriptedAssetPoolWorld(
    opts: {
        /** The asset the account holds and pays in. USDC unless given. */
        asset?: Location;
        remoteFee?: bigint;
        arrivalAfterReads?: number;
        /** The pool that gives no price for an amount in: the asset's, or the one into CASH. */
        noPool?: "asset" | "cash";
        /** The asset the asset pool holds, when shallower than ASSET_RESERVE. */
        assetReserve?: bigint;
        /** The asset pool's rate at inclusion, in basis points of the sizing rate, when it differs. */
        assetAtSubmitBps?: bigint;
        /** The CASH pool's price at inclusion, in basis points of the sizing rate, when it differs. */
        cashAtSubmitBps?: bigint;
        /** The pool's price in the asset for the submitted program's dispatch fee, when it differs from the estimate's. */
        dispatchOnProgram?: bigint;
        /** What the dispatch is charged at the submit, when it differs from the price. */
        dispatchAtSubmit?: bigint;
        /** Asset Hub's dry run rejects the program at InitiateTransfer with this XCM error. */
        assetHubDryRunError?: string;
        peopleDryRunError?: string;
        trapOnAssetHub?: bigint;
        trapOnPeople?: bigint;
        /** The program's deposit fails on People and the CASH sent, less a little the chain charged, sits in its trap. */
        trapOnLanding?: boolean;
    } = {},
) {
    const asset = opts.asset ?? USDC;
    const assetId = localAssetId(asset);
    const remoteFee = opts.remoteFee ?? BUFFER;
    const chain = scriptedChain();
    const state = {
        /** The CASH pool's native price for CASH, in basis points of the sizing-time rate. */
        priceBps: 10_000n,
        /** The asset pool's price in the asset for the native, in basis points of the sizing-time rate. */
        assetBps: 10_000n,
        /** What the pool charges in the asset for the dispatch fee; raise it to move the native. */
        dispatchAsset: DISPATCH_ASSET,
        dispatchOnProgram: opts.dispatchOnProgram,
        dispatchAtSubmit: opts.dispatchAtSubmit,
        /** The asset pool's rate at inclusion, applied on every real submit while set. */
        assetAtSubmitBps: opts.assetAtSubmitBps,
        /** The CASH pool's price at inclusion, applied on every real submit while set. */
        cashAtSubmitBps: opts.cashAtSubmitBps,
        assetAh: 0n,
        cashOnPeople: 0n,
        inFlight: 0n,
        arrivalIn: 0,
        /** Reads of the asset's details: the first of a fee estimate's reads. */
        assetReads: 0,
        /** What every program whose dispatch fee was priced withdraws, in order. */
        priced: [] as bigint[],
        /** The CASH People's trap holds for the account. */
        trapped: null as bigint | null,
        txs: [] as Array<{ call: string; args: ExecuteArgs; options: unknown; watch: WatchLog }>,
    };
    const isAsset = (held: Fungible) => sameLocation(held.id as Location, asset);
    const nativeFor = (cashOut: bigint) => (((cashOut * QUOTED) / BUY) * state.priceBps) / 10_000n;
    const cashFor = (nativeIn: bigint) => (((nativeIn * BUY) / QUOTED) * 10_000n) / state.priceBps;
    const assetFor = (nativeOut: bigint) =>
        (((nativeOut * ASSET_QUOTED) / QUOTED) * state.assetBps) / 10_000n;
    const nativeOutFor = (assetIn: bigint) =>
        (((assetIn * QUOTED) / ASSET_QUOTED) * 10_000n) / state.assetBps;
    // The program as the runtime runs it: the asset withdrawn and the allowance moved to the fees
    // register, the first exchange at the asset pool's rate, the second at the CASH pool's, the
    // CASH sent and the unspent allowance deposited back.
    const run = (args: ExecuteArgs, atDryRun: boolean) => {
        const withdrawn = instruction(args, "WithdrawAsset") as Fungible[];
        if (withdrawn.length !== 1 || !isAsset(withdrawn[0]!)) {
            return { error: incomplete(0, "FailedToTransactAsset") };
        }
        const withdraw = withdrawn[0]!.fun.value;
        if (withdraw > state.assetAh) return { error: incomplete(0, "FailedToTransactAsset") };
        const left = state.assetAh - withdraw;
        const reaped = left < MIN_BALANCE;
        const swept = reaped ? left : 0n;
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        if (!isAsset(payFees) || payFees.fun.value > withdraw) {
            return { error: incomplete(1, "NotHoldingFees") };
        }
        if (payFees.fun.value < FEES_ASSET) return { error: incomplete(4, "NotHoldingFees") };
        const [first, second] = exchangesOf(args);
        const give = (first!.give.value as Fungible[])[0]!.fun.value;
        if (give !== withdraw - payFees.fun.value) return { error: incomplete(2, "NoDeal") };
        if (!atDryRun && state.assetAtSubmitBps !== undefined) {
            state.assetBps = state.assetAtSubmitBps;
        }
        if (!atDryRun && state.cashAtSubmitBps !== undefined) {
            state.priceBps = state.cashAtSubmitBps;
        }
        const nativeOut = nativeOutFor(give);
        if (nativeOut < first!.want[0]!.fun.value) return { error: incomplete(2, "NoDeal") };
        const named = (second!.give.value as { value: { id: Location } }).value.id;
        if (second!.give.type !== "Wild" || !isNative(named)) {
            return { error: incomplete(3, "NoDeal") };
        }
        const cashOut = cashFor(nativeOut);
        if (cashOut < second!.want[0]!.fun.value) return { error: incomplete(3, "NoDeal") };
        // A swept asset sits in the holding beside the CASH and sorts first. A transfer that
        // counts one asset would send it, which Asset Hub refuses; one that names the CASH
        // leaves it.
        const filter = (
            transferOf(args) as unknown as { assets: Array<{ value: { value: { type: string } } }> }
        ).assets[0]!.value.value;
        if (swept > 0n && filter.type !== "AllOf") {
            return { error: incomplete(4, "UntrustedTeleportLocation") };
        }
        // The refund, the swept asset with it, revives a reaped account only at min_balance.
        const refund = swept + payFees.fun.value - FEES_ASSET;
        if (reaped && refund < MIN_BALANCE) {
            return { error: incomplete(6, "FailedToTransactAsset") };
        }
        return {
            give,
            nativeOut,
            teleported: cashOut,
            assetLeft: left + payFees.fun.value - FEES_ASSET,
        };
    };
    const dryRunCall = (args: ExecuteArgs) => {
        const outcome = opts.assetHubDryRunError
            ? { error: incomplete(4, opts.assetHubDryRunError) }
            : run(args, true);
        if ("error" in outcome) {
            return {
                success: true,
                value: {
                    execution_result: { success: false, value: { error: outcome.error } },
                    emitted_events: [],
                    forwarded_xcms: [],
                },
            };
        }
        return {
            success: true,
            value: {
                execution_result: { success: true, value: {} },
                emitted_events: trapped(opts.trapOnAssetHub),
                forwarded_xcms: [
                    [toPeople, [forwardedProgram(transferOf(args), outcome.teleported)]],
                ],
            },
        };
    };
    /** The pool's price in the asset for the submitted program's dispatch. The estimate's, unless a test sets it. */
    const dispatchOnProgram = () => state.dispatchOnProgram ?? state.dispatchAsset;
    const execute = (args: ExecuteArgs) => ({
        decodedCall: { type: "PolkadotXcm", value: { type: "execute", value: args } },
        getEstimatedFees: async (_from: unknown, options: unknown) => {
            expect(options).toEqual({ asset });
            state.priced.push((instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value);
            // The estimate's probe carries the bare fees as its allowance, the submitted program
            // the cushioned one. The fee grows with the call's length, so the two can price apart.
            const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset.fun.value;
            return payFees === FEES_ASSET ? DISPATCH : DISPATCH + 1n;
        },
        createSubmitAndWatch: (_signer: unknown, options: unknown) => {
            const watch: WatchLog = { open: false, finalityReported: false };
            state.txs.push({ call: "convert", args, options, watch });
            const txHash = `0x${state.txs.length.toString(16).padStart(64, "0")}`;
            return scriptedWatch(txHash, watch, () => {
                chain.raise();
                // The dispatch fee is charged in the asset before anything runs.
                const charged = state.dispatchAtSubmit ?? dispatchOnProgram();
                state.assetAh -= charged;
                const outcome = run(args, false);
                if ("error" in outcome) return { ok: false, dispatchError: outcome.error };
                state.assetAh = outcome.assetLeft;
                if (opts.trapOnLanding) {
                    state.trapped = outcome.teleported - CHARGED_BEFORE_TRAP;
                } else {
                    state.inFlight = outcome.teleported - remoteFee;
                    state.arrivalIn = opts.arrivalAfterReads ?? 3;
                }
                // The fee's swap to the native, the two exchanges, and the unused fee swapped back.
                return {
                    ok: true,
                    events: [
                        swapEvent(asset, charged, NATIVE, DISPATCH),
                        swapEvent(asset, outcome.give, NATIVE, outcome.nativeOut),
                        swapEvent(NATIVE, outcome.nativeOut, CASH, outcome.teleported),
                        swapEvent(NATIVE, 1n, asset, 7n),
                    ],
                };
            });
        },
    });
    const assetOnly = (id: number, options?: { at?: string }) => {
        if (id !== assetId) throw new Error(`asset ${id} read on the asset pool tier`);
        if (options?.at !== "best" && options?.at !== "finalized") {
            throw new Error(`read at ${String(options?.at)}`);
        }
    };
    const api = {
        query: {
            System: {
                Number: chain.Number,
                BlockHash: chain.BlockHash,
                Account: {
                    getValue: async () => {
                        throw new Error("native read on the asset pool tier");
                    },
                },
            },
            Assets: {
                Asset: {
                    getValue: async (id: number, options?: { at?: string }) => {
                        assetOnly(id, options);
                        state.assetReads += 1;
                        return { min_balance: MIN_BALANCE };
                    },
                },
                Account: {
                    getValue: async (id: number, _who: string, options?: { at?: string }) => {
                        assetOnly(id, options);
                        return state.assetAh === 0n ? undefined : { balance: state.assetAh };
                    },
                },
            },
        },
        apis: {
            AccountNonceApi: chain.AccountNonceApi,
            AssetConversionApi: {
                // Exact-out on either pool: the native for CASH, or the asset for the native. The
                // dispatch fee is the one native amount priced in the asset, for the estimate's
                // probe and for the program.
                quote_price_tokens_for_exact_tokens: async (
                    give: Location,
                    get: Location,
                    out: bigint,
                ) => {
                    if (isNative(give)) {
                        expect(get).toEqual(CASH);
                        return nativeFor(out);
                    }
                    expect([give, get]).toEqual([asset, NATIVE]);
                    if (out === DISPATCH) return state.dispatchAsset;
                    if (out === DISPATCH + 1n) return dispatchOnProgram();
                    return assetFor(out);
                },
                // Exact-in on either pool, or no price from the one that has stopped giving any.
                quote_price_exact_tokens_for_tokens: async (
                    give: Location,
                    _get: unknown,
                    amount: bigint,
                ) => {
                    if (isNative(give)) return opts.noPool === "cash" ? undefined : cashFor(amount);
                    return opts.noPool === "asset" ? undefined : nativeOutFor(amount);
                },
                get_reserves: async (first: Location, second: Location) => {
                    expect([first, second]).toEqual([NATIVE, asset]);
                    const reserve = opts.assetReserve ?? ASSET_RESERVE;
                    return [reserve * 1_000n, reserve];
                },
            },
            DryRunApi: {
                dry_run_call: async (_origin: unknown, call: { value: { value: ExecuteArgs } }) =>
                    dryRunCall(call.value.value),
            },
            // The program's own fees, priced in the asset and nothing else.
            XcmPaymentApi: {
                query_xcm_weight: xcmPaymentApi.query_xcm_weight,
                query_weight_to_asset_fee: async (_weight: unknown, priced: unknown) => {
                    expect(priced).toEqual({ type: "V5", value: asset });
                    return { success: true, value: LOCAL_ASSET };
                },
                query_delivery_fees: async (_dest: unknown, _message: unknown, priced: unknown) => {
                    expect(priced).toEqual({ type: "V5", value: asset });
                    return {
                        success: true,
                        value: { value: [{ fun: { type: "Fungible", value: DELIVERY_QUOTED } }] },
                    };
                },
            },
        },
        tx: { PolkadotXcm: { execute } },
    };
    const people = scriptedPeopleChain(state);
    const peopleApi = scriptedPeople({
        fee: () => remoteFee,
        error: () => opts.peopleDryRunError,
        trap: opts.trapOnPeople,
        trapped: () => state.trapped,
        held: people.read,
    });
    return { state, chain, nonce: chain.nonce, people, peopleApi, api };
}

/** The asset pool world holding the deposit the top-up was sized at. */
function fundedAssetPool(opts: Parameters<typeof scriptedAssetPoolWorld>[0] = {}) {
    const world = scriptedAssetPoolWorld(opts);
    world.state.assetAh = ASSET_DEPOSIT;
    return world;
}

/**
 * Scripted Asset Hub and People for the direct tier: a holding of CASH itself, its fee reads, and
 * the program as the runtime runs it. There is no pool to exchange through: a program that asks
 * for an exchange fails, and the one price the tier reads is the dispatch fee's in CASH.
 */
function scriptedDirectWorld(
    opts: {
        arrivalAfterReads?: number;
        peopleDryRunError?: string;
        remoteFee?: bigint;
        /** The pool's price in CASH for the submitted program's dispatch fee, when it differs from the estimate's. */
        dispatchOnProgram?: bigint;
        /** What the dispatch is charged at the submit, when it differs from the price. */
        dispatchAtSubmit?: bigint;
        /** The program's deposit fails on People and the CASH sent, less a little the chain charged, sits in its trap. */
        trapOnLanding?: boolean;
    } = {},
) {
    const remoteFee = opts.remoteFee ?? BUFFER;
    const cashId = localAssetId(CASH);
    const chain = scriptedChain();
    const state = {
        /** What the pool charges in CASH for the dispatch fee; raise it to move the native. */
        dispatchCash: DISPATCH_CASH,
        dispatchAtSubmit: opts.dispatchAtSubmit,
        cashAh: 0n,
        cashOnPeople: 0n,
        inFlight: 0n,
        arrivalIn: 0,
        /** Reads of the asset's details: the first of a fee estimate's reads. */
        assetReads: 0,
        /** What every program whose dispatch fee was priced withdraws, in order. */
        priced: [] as bigint[],
        /** The CASH People's trap holds for the account. */
        trapped: null as bigint | null,
        txs: [] as Array<{ call: string; args: ExecuteArgs; options: unknown; watch: WatchLog }>,
    };
    // The program as the runtime runs it: the CASH withdrawn, the allowance moved to the fees
    // register, the rest sent and the unspent allowance deposited back. An account the
    // withdrawal leaves under min_balance is reaped, and the refund revives it only at
    // min_balance.
    const run = (args: ExecuteArgs) => {
        if (args.message.value.some((step) => step.type === "ExchangeAsset")) {
            return { error: incomplete(2, "NoDeal") };
        }
        const withdrawn = instruction(args, "WithdrawAsset") as Fungible[];
        if (withdrawn.length !== 1 || !isCash(withdrawn[0]!)) {
            return { error: incomplete(0, "FailedToTransactAsset") };
        }
        const withdraw = withdrawn[0]!.fun.value;
        if (withdraw > state.cashAh) return { error: incomplete(0, "FailedToTransactAsset") };
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        if (!isCash(payFees) || payFees.fun.value < FEES_ASSET) {
            return { error: incomplete(2, "NotHoldingFees") };
        }
        const left = state.cashAh - withdraw;
        const refund = payFees.fun.value - FEES_ASSET;
        if (left < MIN_BALANCE_CASH && left + refund < MIN_BALANCE_CASH) {
            return { error: incomplete(4, "FailedToTransactAsset") };
        }
        return { teleported: withdraw - payFees.fun.value, left: left + refund };
    };
    /** The pool's price in CASH for the submitted program's dispatch. The estimate's, unless a test sets it. */
    const dispatchOnProgram = () => opts.dispatchOnProgram ?? state.dispatchCash;
    const execute = (args: ExecuteArgs) => ({
        decodedCall: { type: "PolkadotXcm", value: { type: "execute", value: args } },
        getEstimatedFees: async (_from: unknown, options: unknown) => {
            expect(options).toEqual({ asset: CASH });
            state.priced.push((instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value);
            // The estimate's probe carries the bare fees as its allowance, the submitted program
            // the cushioned one, so the two can price apart.
            const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset.fun.value;
            return payFees === FEES_ASSET ? DISPATCH : DISPATCH + 1n;
        },
        createSubmitAndWatch: (_signer: unknown, options: unknown) => {
            const watch: WatchLog = { open: false, finalityReported: false };
            state.txs.push({ call: "convert", args, options, watch });
            const txHash = `0x${state.txs.length.toString(16).padStart(64, "0")}`;
            return scriptedWatch(txHash, watch, () => {
                chain.raise();
                // The dispatch fee is charged in CASH before anything runs.
                const charged = state.dispatchAtSubmit ?? dispatchOnProgram();
                state.cashAh -= charged;
                const outcome = run(args);
                if ("error" in outcome) return { ok: false, dispatchError: outcome.error };
                state.cashAh = outcome.left;
                if (opts.trapOnLanding) {
                    state.trapped = outcome.teleported - CHARGED_BEFORE_TRAP;
                } else {
                    state.inFlight = outcome.teleported - remoteFee;
                    state.arrivalIn = opts.arrivalAfterReads ?? 3;
                }
                // The fee's swap to the native, and the unused fee swapped back into CASH.
                return {
                    ok: true,
                    events: [
                        swapEvent(CASH, charged, NATIVE, DISPATCH),
                        swapEvent(NATIVE, 1n, CASH, 7n),
                    ],
                };
            });
        },
    });
    const cashOnly = (id: number, options?: { at?: string }) => {
        if (id !== cashId) throw new Error(`asset ${id} read on the direct tier`);
        if (options?.at !== "best" && options?.at !== "finalized") {
            throw new Error(`read at ${String(options?.at)}`);
        }
    };
    const api = {
        query: {
            System: {
                Number: chain.Number,
                BlockHash: chain.BlockHash,
                Account: {
                    getValue: async () => {
                        throw new Error("native read on the direct tier");
                    },
                },
            },
            Assets: {
                Asset: {
                    getValue: async (id: number, options?: { at?: string }) => {
                        cashOnly(id, options);
                        state.assetReads += 1;
                        return { min_balance: MIN_BALANCE_CASH };
                    },
                },
                Account: {
                    getValue: async (id: number, _who: string, options?: { at?: string }) => {
                        cashOnly(id, options);
                        return state.cashAh === 0n ? undefined : { balance: state.cashAh };
                    },
                },
            },
        },
        apis: {
            AccountNonceApi: chain.AccountNonceApi,
            AssetConversionApi: {
                // The one price the tier asks for: the dispatch fee in CASH, for the estimate's
                // probe and for the program.
                quote_price_tokens_for_exact_tokens: async (
                    give: unknown,
                    get: unknown,
                    out: bigint,
                ) => {
                    expect([give, get]).toEqual([CASH, NATIVE]);
                    if (out === DISPATCH) return state.dispatchCash;
                    if (out === DISPATCH + 1n) return dispatchOnProgram();
                    throw new Error(`a quote for ${out} of the native on the direct tier`);
                },
                quote_price_exact_tokens_for_tokens: async () => {
                    throw new Error("exact-in quote on the direct tier");
                },
            },
            DryRunApi: {
                dry_run_call: async (_origin: unknown, call: { value: { value: ExecuteArgs } }) => {
                    const outcome = run(call.value.value);
                    if ("error" in outcome) {
                        return {
                            success: true,
                            value: {
                                execution_result: {
                                    success: false,
                                    value: { error: outcome.error },
                                },
                                emitted_events: [],
                                forwarded_xcms: [],
                            },
                        };
                    }
                    const forwarded = forwardedProgram(
                        transferOf(call.value.value),
                        outcome.teleported,
                    );
                    return {
                        success: true,
                        value: {
                            execution_result: { success: true, value: {} },
                            emitted_events: [],
                            forwarded_xcms: [[toPeople, [forwarded]]],
                        },
                    };
                },
            },
            // The program's own fees, priced in CASH and nothing else.
            XcmPaymentApi: {
                query_xcm_weight: xcmPaymentApi.query_xcm_weight,
                query_weight_to_asset_fee: async (_weight: unknown, priced: unknown) => {
                    expect(priced).toEqual({ type: "V5", value: CASH });
                    return { success: true, value: LOCAL_ASSET };
                },
                query_delivery_fees: async (_dest: unknown, _message: unknown, priced: unknown) => {
                    expect(priced).toEqual({ type: "V5", value: CASH });
                    return {
                        success: true,
                        value: { value: [{ fun: { type: "Fungible", value: DELIVERY_ASSET } }] },
                    };
                },
            },
        },
        tx: { PolkadotXcm: { execute } },
    };
    const people = scriptedPeopleChain(state);
    const peopleApi = scriptedPeople({
        fee: () => remoteFee,
        error: () => opts.peopleDryRunError,
        trapped: () => state.trapped,
        held: people.read,
    });
    return { state, chain, nonce: chain.nonce, people, peopleApi, api };
}

/** The direct tier's world holding the deposit the top-up was sized at. */
function fundedDirect(opts: Parameters<typeof scriptedDirectWorld>[0] = {}) {
    const world = scriptedDirectWorld(opts);
    world.state.cashAh = DIRECT_DEPOSIT;
    return world;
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
    const submitted: boolean[] = [];
    const settled: boolean[] = [];
    let now = 1_000;
    for (let tick = 0; tick < ticks; tick += 1) {
        now += 1_000;
        const result = await tickOnce(
            {
                chain: {
                    assetHub: world.api as never,
                    individuality: world.peopleApi as never,
                },
                codecs: CODECS,
                network: NETWORK,
                route,
                transfer: "teleport",
                signer: { publicKey: ACCOUNT_KEY } as never,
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
        submitted.push(result.value.submitted);
        settled.push(result.value.settled);
        if (result.value.step === "done") break;
    }
    return { steps, submitted, settled, state, txs: world.state.txs.map((t) => t.call) };
}

/** What a run failed with, for a test that reads the error's fields. */
const caught = (run: Promise<unknown>) => run.catch((error: unknown) => error);

describe("tickOnce", () => {
    it("turns a deposit into CASH on People one tick at a time: funding program, arrival, done", async () => {
        const world = scriptedWorld({ arrivalAfterReads: 2 });
        // Nothing has arrived: the tick waits and the clock has not started.
        const idle = await drive(world, 1);
        expect(idle.steps).toEqual(["await-deposit"]);
        expect(idle.submitted).toEqual([false]);
        expect(idle.settled).toEqual([false]);
        expect(idle.state.fundsSeenAt).toBeNull();

        world.state.nativeAh = MAX_IN + KEEP;
        const run = await drive(world, 6, idle.state);
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
        // Only the tick that sent the program reports a submit.
        expect(run.submitted).toEqual([true, false, false]);
        expect(run.txs).toEqual(["convert"]);
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true });
        // The clock started on the first tick that saw funds, and only then.
        expect(run.state.fundsSeenAt).toBe(2_000);
        expect(world.state.cashOnPeople).toBeGreaterThanOrEqual(SETTLE);
        // Nothing native is left behind: the account ends at zero by construction.
        expect(world.state.nativeAh).toBe(0n);
    });

    it("sends nothing, and records no submit, when the run was stopped during the tick", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = MAX_IN + KEEP;
        const state = freshTickState();
        let asked = 0;
        const stopped = drive(world, 1, state, POOL, NATIVE_TERMS, {
            maySubmit: () => {
                asked += 1;
                return false;
            },
        });
        await expect(stopped).rejects.toThrow(
            "funding program not sent: the run was stopped during the tick",
        );
        expect(asked).toBe(1);
        expect(world.state.txs).toEqual([]);
        expect(world.state.nativeAh).toBe(MAX_IN + KEEP);
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false, nonceAtSubmit: null });

        // Allowed again, the same deposit converts.
        const allowed = await drive(world, 1, state, POOL, NATIVE_TERMS, { maySubmit: () => true });
        expect(allowed.steps).toEqual(["convert"]);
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
        // Everything the fees leave is given, however far past the quote for the target. With that
        // surplus the floor is the quote for the whole spend less the slippage `drive` passes, so
        // the surplus converts at the quoted price too.
        const exchange = exchangeOf(args);
        const given = FUND - OVERHEAD;
        expect(exchange.give.value[0]!.fun.value).toBe(given);
        expect(given).toBeGreaterThan(MAX_IN);
        expect(exchange.want[0]!.fun.value).toBe((((given * BUY) / QUOTED) * 9_800n) / 10_000n);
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
        expect(transfer.remote_xcm.map((step) => step.type)).toEqual([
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
        expect(tx!.options).toEqual({ mortality: MORTALITY });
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

    it("refuses a signer whose public key is not an account id of 32 bytes", async () => {
        for (const length of [31, 33]) {
            const signer = { publicKey: new Uint8Array(length).fill(7) } as never;
            expect(await refusedInput({ signer })).toBe(
                `the signer's public key is ${length} bytes, not an account id of 32`,
            );
        }
    });

    it("takes the account from the signer, whatever address or key the input still carries", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = FUND;
        const dryRunApi = world.api.apis.DryRunApi;
        const dryRun = dryRunApi.dry_run_call;
        let origin: unknown;
        dryRunApi.dry_run_call = async (...args: Parameters<typeof dryRun>) => {
            origin = args[0];
            return dryRun(...args);
        };
        const stale = { address: "5Other", beneficiaryHex: `0x${"09".repeat(32)}` };
        await drive(world, 1, freshTickState(), POOL, NATIVE_TERMS, stale as never);
        expect(origin).toEqual({ type: "system", value: { type: "Signed", value: ACCOUNT } });
        const transfer = instruction(world.state.txs[0]!.args, "InitiateTransfer") as {
            remote_xcm: Array<{ value?: unknown }>;
        };
        const deposit = transfer.remote_xcm[2]!.value as {
            beneficiary: { interior: { value: { value: { id: string } } } };
        };
        expect(deposit.beneficiary.interior.value.value.id).toBe(BENEFICIARY_HEX);
    });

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

    it("converts an account the chain will not close, and leaves the existential deposit on it", async () => {
        const world = scriptedWorld({ arrivalAfterReads: 1 });
        world.state.nativeAh = MAX_IN + KEEP + EXISTENTIAL_DEPOSIT;
        world.state.consumers = 1;
        const run = await drive(world, 3);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(withdrawOf(world.state.txs[0]!.args)).toBe(MAX_IN + KEEP - DISPATCH);
        expect(world.state.nativeAh).toBe(EXISTENTIAL_DEPOSIT);
        expect(world.state.cashOnPeople).toBeGreaterThanOrEqual(SETTLE);
    });

    it("leaves the existential deposit once the chain refused the withdrawal, whatever the account shows", async () => {
        // The reference is taken after the tick's read and its dry run, and is gone again by the
        // next read: every read shows an account the program may empty, and the chain will not
        // close it.
        const world = scriptedWorld({ arrivalAfterReads: 1 });
        world.state.nativeAh = ASK + KEEP;
        world.state.consumersAtSubmit = 1;
        const state = freshTickState();
        await expect(drive(world, 1, state)).rejects.toThrow(
            /funding program dispatch rejected: WithdrawAsset failed with FailedToTransactAsset/,
        );
        expect(withdrawOf(world.state.txs[0]!.args)).toBe(ASK + KEEP - DISPATCH);
        expect(state.rejections).toBe(1);

        const retry = await drive(world, 2, state);
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(withdrawOf(world.state.txs[1]!.args)).toBe(
            ASK + KEEP - DISPATCH - EXISTENTIAL_DEPOSIT - DISPATCH,
        );
        expect(world.state.nativeAh).toBe(EXISTENTIAL_DEPOSIT);
    });

    it("converts a small account the chain will not close at the ask, a refused attempt included", async () => {
        // Small enough that the headroom is under the existential deposit: after the refused
        // attempt's fee, only what the ask carries on top still clears the gate.
        const target = 20_000n;
        const terms: ConversionTerms = { ...NATIVE_TERMS, remoteFeeBuffer: 1_000n };
        const quoted = ((target + terms.remoteFeeBuffer) * QUOTED) / BUY;
        const asked = withHeadroom(quoted, 100n);
        expect(asked - quoted).toBeLessThan(EXISTENTIAL_DEPOSIT);
        const world = scriptedWorld({ arrivalAfterReads: 1, remoteFee: 500n });
        world.state.nativeAh = asked + KEEP + EXISTENTIAL_DEPOSIT + DISPATCH;
        world.state.consumersAtSubmit = 1;
        const state = freshTickState();
        await expect(drive(world, 1, state, POOL, terms, { target })).rejects.toThrow(
            /WithdrawAsset failed with FailedToTransactAsset/,
        );

        const retry = await drive(world, 2, state, POOL, terms, { target });
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(world.state.nativeAh).toBe(EXISTENTIAL_DEPOSIT);
        expect(world.state.cashOnPeople).toBeGreaterThanOrEqual(target);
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
            { tier: "direct" },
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
        const error = await drive(world, 1).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(NoPoolPriceError);
        expect(error).toMatchObject({ message: "no pool prices what the deposit converts" });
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

    // Anyone can trap a unit of CASH of their own under the account's key while its own is on the
    // way, and People says so in an event.
    it("waits for the arrival past a trap event under the account's key that is far short of what the program had to land", async () => {
        const world = scriptedWorld({ arrivalAfterReads: 3 });
        world.state.nativeAh = MAX_IN + KEEP;
        const state = freshTickState();
        await drive(world, 1, state); // the submit
        world.state.peopleEvents = [
            {
                event: {
                    type: "PolkadotXcm",
                    value: {
                        type: "AssetsTrapped",
                        value: {
                            hash: trapKey(CODECS, NETWORK, BENEFICIARY_HEX, 1n),
                            assets: {
                                type: "V5",
                                value: [
                                    {
                                        id: NETWORK.cash.locationOnPeople,
                                        fun: { type: "Fungible", value: 1n },
                                    },
                                ],
                            },
                        },
                    },
                },
            },
        ];
        expect((await drive(world, 1, state)).steps).toEqual(["await-arrival"]);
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

describe("tickOnce on the PSM tier", () => {
    const drivePsm = (
        world: Driveable,
        ticks: number,
        state: TickState = freshTickState(),
        overrides: Partial<TickInput> = {},
    ) => drive(world, ticks, state, PSM, PSM_TERMS, overrides);

    it("mints the USDt through the PSM and sends the CASH one tick at a time: batch, arrival, done", async () => {
        const world = scriptedPsmWorld({ arrivalAfterReads: 2 });
        const idle = await drivePsm(world, 1);
        expect(idle.steps).toEqual(["await-deposit"]);
        expect(idle.state.fundsSeenAt).toBeNull();

        world.state.usdtAh = PSM_DEPOSIT;
        const run = await drivePsm(world, 6, idle.state);
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true, psmRefusals: 0 });
        // The destination fee took the buffer exactly, so the target landed. The account keeps
        // USDt's min_balance, which kept it alive through the batch, the unspent part of the fee
        // allowance the program deposited back, and the dispatch fee's margin, which a charge at
        // the priced fee did not take.
        expect(world.state.cashOnPeople).toBe(PSM_LANDED);
        expect(PSM_LANDED).toBe(SETTLE);
        expect(world.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);

        const [tx] = world.state.txs;
        // The mint takes everything the dispatch fee with its margin and the held-back USDt
        // leave, at the route's fee verbatim.
        expect(tx!.mint).toEqual({
            internal_asset: CASH,
            external_asset: USDT,
            external_amount: PSM_DEPOSIT - DISPATCH_KEPT - HELD_BACK,
            max_fee: PSM.feeRate,
        });
        // The program withdraws what the mint paid out and the fee allowance in USDt, pays the
        // fees from that allowance, exchanges nothing, and ends by refunding the surplus.
        const withdrawn = instruction(tx!.args, "WithdrawAsset") as Fungible[];
        expect(withdrawn.find(isCash)!.fun.value).toBe(PSM_LANDED + BUFFER);
        expect(withdrawn.find(isUsdt)!.fun.value).toBe(ALLOWANCE);
        const payFees = (instruction(tx!.args, "PayFees") as { asset: Fungible }).asset;
        expect(isUsdt(payFees)).toBe(true);
        expect(payFees.fun.value).toBe(ALLOWANCE);
        expect(instruction(tx!.args, "ExchangeAsset")).toBeUndefined();
        expect(tx!.args.message.value.slice(-2).map((step) => step.type)).toEqual([
            "RefundSurplus",
            "DepositAsset",
        ]);
        expect(transferOf(tx!.args).remote_fees.value.value[0]!.fun.value).toBe(EARMARK);
        expect(tx!.args.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        // The dispatch fee is charged in USDt, the one thing the account holds.
        expect(tx!.options).toEqual({ mortality: MORTALITY, asset: USDT });
    });

    it("holds the gate at the deposit the top-up was sized at: the native rising since does not raise it, nor its falling lower it", async () => {
        // The fees in the deposit are priced through the USDt pool, so pricing them again at the
        // tick would raise the bar under a deposit that was exactly right when it was sized. The
        // native gains a twentieth before the deposit arrives.
        const moved = DISPATCH_ASSET + DISPATCH_ASSET / 20n;
        const live = psmDepositNeeded(BUY, PSM, {
            dispatchExternal: moved,
            localExternal: LOCAL_ASSET,
            deliveryExternal: DELIVERY_ASSET,
            minBalanceExternal: MIN_BALANCE,
        });
        expect(live).toBeGreaterThan(PSM_DEPOSIT);

        const world = fundedPsm({ arrivalAfterReads: 1 });
        world.state.dispatchUsdt = moved;
        const run = await drivePsm(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The margin gave up what the rise took, and the mint is still the one that pays out
        // the target.
        expect(world.state.txs[0]!.mint.external_amount).toBe(sizePsmMint(BUY, PSM).externalIn);

        // Nor does the native falling lower it: the sized figure is what the buyer was asked.
        const short = scriptedPsmWorld();
        short.state.dispatchUsdt = DISPATCH_ASSET / 2n;
        short.state.usdtAh = PSM_DEPOSIT - 1n;
        expect((await drivePsm(short, 1)).steps).toEqual(["await-deposit"]);
        expect(short.state.txs).toEqual([]);
    });

    it("gates on the live figure once part of the target is on People, where the sized deposit covers more than is still owed", async () => {
        // A buffer under 1% of the amounts, so the earmark follows the amount it is sized on.
        const buffer = 20_000n;
        const terms: ConversionTerms = { ...PSM_TERMS, remoteFeeBuffer: buffer };
        const onPeople = 2_000_000n;
        const owed = SETTLE + buffer - onPeople;
        const needed = sizePsmMint(owed, PSM).externalIn + BEYOND_SPEND;
        expect(needed).toBeLessThan(PSM_DEPOSIT);

        const world = scriptedPsmWorld({ arrivalAfterReads: 1, remoteFee: buffer });
        const state = freshTickState();
        world.state.cashOnPeople = onPeople;
        world.state.usdtAh = needed - 1n;
        expect((await drive(world, 1, state, PSM, terms)).steps).toEqual(["await-deposit"]);
        world.state.usdtAh = needed;
        expect((await drive(world, 3, state, PSM, terms)).steps).toEqual(["convert", "done"]);
        // Everything the fees and the dispatch fee's margin leave is minted, and the earmark is
        // sized on what is still owed, not on the whole target.
        const [tx] = world.state.txs;
        expect(tx!.mint.external_amount).toBe(needed - DISPATCH_KEPT - HELD_BACK);
        const earmark = transferOf(tx!.args).remote_fees.value.value[0]!.fun.value;
        expect(earmark).toBe(destinationEarmark(owed, buffer));
        expect(earmark).toBeLessThan(destinationEarmark(SETTLE + buffer, buffer));
    });

    it("converts everything the account holds; the surplus lands as extra CASH", async () => {
        const world = scriptedPsmWorld({ arrivalAfterReads: 1 });
        world.state.usdtAh = PSM_DEPOSIT + 1_000_000n;
        const run = await drivePsm(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.txs[0]!.mint.external_amount).toBe(
            PSM_DEPOSIT + 1_000_000n - DISPATCH_KEPT - HELD_BACK,
        );
        expect(world.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);
        expect(world.state.cashOnPeople).toBeGreaterThan(PSM_LANDED);
    });

    it("waits on a deposit short of the bare mint without pricing the fees, which a deposit that small could not carry", async () => {
        const bare = sizePsmMint(BUY, PSM).externalIn;
        const world = scriptedPsmWorld();
        // Below the min_balance a fee estimate has nothing to carve a batch from.
        for (const deposit of [MIN_BALANCE - 1n, bare - 1n]) {
            world.state.usdtAh = deposit;
            expect((await drivePsm(world, 1)).steps).toEqual(["await-deposit"]);
        }
        expect(world.state.assetReads).toBe(0);
        // From the bare mint up the fees are priced, and the sized deposit is what is waited for.
        world.state.usdtAh = bare;
        expect((await drivePsm(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBeGreaterThan(0);
        expect(world.state.txs).toEqual([]);
    });

    it("prices the dispatch fee on the batch it sends: one dearer than the estimate's is carved again", async () => {
        // The estimate prices a batch carved with no dispatch fee kept out, whose mint is the
        // larger. This chain charges twice as much for the batch the tick then carves.
        const deposit = PSM_DEPOSIT + 100_000n;
        const world = scriptedPsmWorld({
            arrivalAfterReads: 1,
            dispatchFor: (mint) =>
                mint.external_amount < deposit - MIN_BALANCE - FEES_ASSET
                    ? 2n * DISPATCH
                    : DISPATCH,
        });
        world.state.usdtAh = deposit;
        const run = await drivePsm(world, 3);
        expect(run.steps).toEqual(["convert", "done"]);
        // The estimate's probe and the first carve are each priced as carved from the whole
        // deposit: the fee has a part per byte, and an amount's encoding grows with the amount.
        expect(world.state.priced).toEqual([
            deposit - MIN_BALANCE - FEES_ASSET,
            deposit - DISPATCH_KEPT - HELD_BACK,
        ]);
        // The mint leaves the fee the batch is really charged, with its margin, so the account
        // ends holding the min_balance, the refund and that margin. Carved with the estimate's
        // fee the batch would reap it.
        const charged = 2n * DISPATCH_ASSET;
        expect(world.state.txs[0]!.mint.external_amount).toBe(
            deposit - withFeeMargin(charged) - HELD_BACK,
        );
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true, rejections: 0 });
        expect(world.state.usdtAh).toBe(
            MIN_BALANCE + ALLOWANCE - FEES_ASSET + withFeeMargin(charged) - charged,
        );
    });

    it("does not submit a batch that would land short of the target: the native rose past what the deposit carries for the dispatch fee", async () => {
        // The most the dispatch fee can take and still leave the bare mint. The gate holds at the
        // sized deposit, so only the dry run sees that one unit more lands short.
        const carried = BEYOND_SPEND - HELD_BACK;
        const world = fundedPsm();
        world.state.dispatchUsdt = carried + 1n;
        const state = freshTickState();
        await expect(drivePsm(world, 1, state)).rejects.toThrow(
            /not submitted: only 4999999 of 5000000 underlying would reach the beneficiary on People/,
        );
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false, psmRefusals: 0 });
        expect(world.state.txs).toEqual([]);
        expect(world.state.usdtAh).toBe(PSM_DEPOSIT);

        // One unit less and the bare mint is left: the target lands exactly, and that batch goes out.
        const exact = fundedPsm({ arrivalAfterReads: 1 });
        exact.state.dispatchUsdt = carried;
        expect((await drivePsm(exact, 3)).steps).toEqual(["convert", "done"]);
        expect(exact.state.cashOnPeople).toBe(SETTLE);
    });

    it("finds the CASH the batch left in People's trap from the amount the batch withdrew, and ends the run as trapped", async () => {
        const world = fundedPsm({ trapOnLanding: true });
        const state = freshTickState();
        expect((await drivePsm(world, 1, state)).steps).toEqual(["convert"]);
        // A mint's events do not say what went out: it is what the batch was built to withdraw,
        // as the dry run received it on People, with what People charged there.
        expect(state.sentToPeople).toBe(PSM_LANDED + BUFFER);
        expect(state.peopleFeeCash).toBe(BUFFER);
        const error = await caught(drivePsm(world, 1, state));
        expect(error).toBeInstanceOf(FundingTrappedError);
        expect(error).toMatchObject({
            amount: PSM_LANDED + BUFFER - CHARGED_BEFORE_TRAP,
            claimerHex: BENEFICIARY_HEX,
        });
        expect((error as FundingTrappedError).key).toBe(
            trapKey(CODECS, NETWORK, BENEFICIARY_HEX, world.state.trapped!),
        );
        // Nothing converts again while the trap stands.
        expect(world.state.txs.map((tx) => tx.call)).toEqual(["convert"]);
    });

    it("retries a mint the PSM refuses at the dry run, and holds at the refusal the caller named, not one sooner, with nothing spent", async () => {
        for (const maxPsmRefusals of [2, 4]) {
            const world = fundedPsm({ refuse: "ExceedsMaxPsmDebt" });
            const state = freshTickState();
            const attempt = () => drivePsm(world, 1, state, { maxPsmRefusals });
            for (let refusals = 1; refusals < maxPsmRefusals; refusals += 1) {
                await expect(attempt()).rejects.toThrow(
                    /not submitted: Asset Hub rejects the program: Psm.ExceedsMaxPsmDebt/,
                );
                expect(state.psmRefusals).toBe(refusals);
            }
            const held = await caught(attempt());
            expect(held).toBeInstanceOf(FundingHeldError);
            expect(held).toMatchObject({ kind: "unavailable", reason: "Psm.ExceedsMaxPsmDebt" });
            // Every later tick meets the same hold.
            await expect(attempt()).rejects.toBeInstanceOf(FundingHeldError);
            // Nothing went out and the deposit stays on the account, in USDt.
            expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false, rejections: 0 });
            expect(world.state.txs).toEqual([]);
            expect(world.state.usdtAh).toBe(PSM_DEPOSIT);
        }
    });

    it("holds at once on a refusal no retry can clear, without spending the count", async () => {
        // The mint carries the rate the route froze and everything the deposit leaves, so a
        // refusal of those is the same refusal every tick. Retrying it only delays the hold.
        for (const refuse of [
            "FeeTooHigh",
            "BelowMinimumSwap",
            "AmountTooSmallAfterConversion",
        ] as const) {
            const world = fundedPsm({ refuse });
            const state = freshTickState();
            const held = await caught(drivePsm(world, 1, state));
            expect(held).toBeInstanceOf(FundingHeldError);
            expect(held).toMatchObject({ kind: "will-not-serve", reason: `Psm.${refuse}` });
            await expect(drivePsm(world, 1, state)).rejects.toBeInstanceOf(FundingHeldError);
            // Held on the first: the count is untouched and nothing went out.
            expect(state).toMatchObject({ psmRefusals: 0, attempts: 0, xcmSubmitted: false });
            expect(world.state.txs).toEqual([]);
            expect(world.state.usdtAh).toBe(PSM_DEPOSIT);
        }
    });

    it("counts the PSM's refusals only: a dry run that does not answer, or one rejected by something else, is not counted", async () => {
        const world = fundedPsm({ refuse: "MintingStopped" });
        const state = freshTickState();
        await expect(drivePsm(world, 1, state)).rejects.toThrow(/Psm.MintingStopped/);
        expect(state.psmRefusals).toBe(1);
        // The dry run of the batch does not answer: a transport error, which is not a refusal.
        world.state.dryRunDown = true;
        await expect(drivePsm(world, 1, state)).rejects.toThrow(/connection dropped/);
        world.state.dryRunDown = false;
        expect(state.psmRefusals).toBe(1);
        // People fails the forwarded program: a rejection, but not the PSM's.
        world.state.refuse = null;
        world.state.peopleError = "TooExpensive";
        await expect(drivePsm(world, 1, state)).rejects.toThrow(
            /not submitted: the forwarded program fails on People with TooExpensive/,
        );
        expect(state.psmRefusals).toBe(1);
        world.state.peopleError = undefined;
        // Asset Hub fails the program itself at the dry run: not the PSM's either.
        world.state.programError = "FeesNotMet";
        await expect(drivePsm(world, 1, state)).rejects.toThrow(
            /not submitted: Asset Hub rejects the program: InitiateTransfer failed with FeesNotMet/,
        );
        expect(state.psmRefusals).toBe(1);
        world.state.programError = undefined;
        // Two more refusals of the PSM's own reach the hold.
        world.state.refuse = "AllSwapsStopped";
        await expect(drivePsm(world, 1, state)).rejects.toThrow(
            /not submitted: Asset Hub rejects the program: Psm.AllSwapsStopped/,
        );
        expect(state.psmRefusals).toBe(2);
        await expect(drivePsm(world, 1, state)).rejects.toBeInstanceOf(FundingHeldError);
        expect(world.state.txs).toEqual([]);
    });

    it("a refusal at inclusion costs the dispatch fee in USDt and counts once, as the PSM's and not as a rejected program; the run waits for the fee to be made up, then mints once the PSM takes it", async () => {
        const world = fundedPsm({
            refuse: "MintingStopped",
            refuseAtInclusion: true,
            arrivalAfterReads: 1,
        });
        const state = freshTickState();
        await expect(drivePsm(world, 1, state)).rejects.toThrow(
            /psm batch dispatch rejected: Psm.MintingStopped/,
        );
        expect(state).toMatchObject({
            attempts: 1,
            psmRefusals: 1,
            rejections: 0,
            lastRejection: null,
            xcmSubmitted: false,
            nonceAtSubmit: null,
        });
        // The batch rolled back whole: the deposit is still USDt, the dispatch fee lighter.
        expect(world.state.usdtAh).toBe(PSM_DEPOSIT - DISPATCH_ASSET);

        // The PSM reopens. The deposit is short of the sized figure by the fee, so the run waits
        // for more.
        world.state.refuse = null;
        expect((await drivePsm(world, 1, state)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toHaveLength(1);
        // The fee is made up: the next tick mints, priced afresh.
        world.state.usdtAh += DISPATCH_ASSET;
        const retry = await drivePsm(world, 4, state);
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(state).toMatchObject({ attempts: 2, psmRefusals: 1, xcmSubmitted: true });
        expect(world.state.cashOnPeople).toBe(PSM_LANDED);
        expect(world.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);
    });

    it("holds at a refusal met at inclusion once it is the one the caller named, and at once on one no retry can clear", async () => {
        const paused = fundedPsm({ refuse: "AllSwapsStopped", refuseAtInclusion: true });
        const state = freshTickState();
        const held = await caught(drivePsm(paused, 1, state, { maxPsmRefusals: 1 }));
        expect(held).toBeInstanceOf(FundingHeldError);
        expect(held).toMatchObject({ kind: "unavailable", reason: "Psm.AllSwapsStopped" });
        expect(state).toMatchObject({ attempts: 1, psmRefusals: 1, rejections: 0 });
        expect(paused.state.usdtAh).toBe(PSM_DEPOSIT - DISPATCH_ASSET);

        const unserved = fundedPsm({ refuse: "FeeTooHigh", refuseAtInclusion: true });
        const other = freshTickState();
        const never = await caught(drivePsm(unserved, 1, other));
        expect(never).toBeInstanceOf(FundingHeldError);
        expect(never).toMatchObject({ kind: "will-not-serve", reason: "Psm.FeeTooHigh" });
        expect(other).toMatchObject({ attempts: 1, psmRefusals: 0, rejections: 0 });
        expect(unserved.state.usdtAh).toBe(PSM_DEPOSIT - DISPATCH_ASSET);
    });

    /** Drives one tick whose submit never hears back, bounded short, and expects the bound. */
    async function lostBatch(world: Driveable, state: TickState) {
        await expect(drivePsm(world, 1, state, { inclusionTimeoutMs: 20 })).rejects.toThrow(
            /psm batch submit: Transaction timed out after 0.02s/,
        );
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: 0 });
    }

    it("settles a batch whose answer was lost as landed from the moved nonce and the deposit it left, on an account that stands", async () => {
        const world = fundedPsm({ loseAnswer: true, arrivalAfterReads: 3 });
        const state = freshTickState();
        await lostBatch(world, state);
        // The batch left the min_balance, the refund and the fee's margin, so the account is not
        // reaped and its nonce does not start over: the nonce moved and the deposit short of the
        // mint say it ran.
        expect(world.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);
        const run = await drivePsm(world, 4, state);
        expect(run.steps).toEqual(["await-arrival", "await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: null,
            inclusionBlock: null,
        });
        expect(world.state.cashOnPeople).toBe(PSM_LANDED);
    });

    it("reads a batch refused at inclusion whose answer was lost as landed when its fee left the deposit short of the sized figure, and sends it again when it did not", async () => {
        // The limit `settleLostSubmit` documents. The refused batch cost its fee, which leaves the
        // deposit short of the sized figure, and with the nonce moved that is what a batch that
        // ran looks like.
        const world = fundedPsm({
            loseAnswer: true,
            refuse: "MintingStopped",
            refuseAtInclusion: true,
        });
        const state = freshTickState();
        await lostBatch(world, state);
        expect(world.state.usdtAh).toBe(PSM_DEPOSIT - DISPATCH_ASSET);
        world.state.refuse = null;
        const run = await drivePsm(world, 3, state);
        expect(run.steps).toEqual(["await-arrival", "await-arrival", "await-arrival"]);
        expect(run.txs).toEqual(["convert"]);
        expect(state).toMatchObject({ xcmSubmitted: true, psmRefusals: 0, rejections: 0 });
        expect(world.state.cashOnPeople).toBe(0n);

        // A deposit that still clears the sized figure after the fee is not taken as landed: the
        // next tick prices the batch again and sends it.
        const roomy = scriptedPsmWorld({
            loseAnswer: true,
            refuse: "MintingStopped",
            refuseAtInclusion: true,
        });
        roomy.state.usdtAh = PSM_DEPOSIT + DISPATCH_ASSET;
        const retried = freshTickState();
        await lostBatch(roomy, retried);
        roomy.state.refuse = null;
        await expect(drivePsm(roomy, 1, retried, { inclusionTimeoutMs: 20 })).rejects.toThrow(
            /psm batch submit: Transaction timed out after 0.02s/,
        );
        expect(roomy.state.txs).toHaveLength(2);
        expect(retried).toMatchObject({ attempts: 2, nonceAtSubmit: 1 });
        expect(roomy.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);
    });

    it("counts a batch the chain rejects for its own reasons as a paid rejection, never as a refusal by the PSM", async () => {
        // The pool moves against the dispatch fee between the pricing and the block, by more
        // than the fee's margin and the allowance: the mint then leaves the account under
        // min_balance and reaps it, and the program has no USDt to withdraw.
        const rise = DISPATCH_MARGIN + ALLOWANCE + 1n;
        const world = fundedPsm();
        const state = freshTickState();
        const attempt = () =>
            drivePsm(world, 1, state, {
                maxProgramRejections: 2,
                onBeforeSubmit: () => {
                    world.state.dispatchUsdt += rise;
                },
            });
        await expect(attempt()).rejects.toThrow(
            /psm batch dispatch rejected: WithdrawAsset failed with FailedToTransactAsset/,
        );
        expect(state).toMatchObject({
            attempts: 1,
            rejections: 1,
            psmRefusals: 0,
            xcmSubmitted: false,
        });
        expect(world.state.usdtAh).toBe(PSM_DEPOSIT - DISPATCH_ASSET - rise);

        // The fee is made up, the pool comes back and moves again: the same answer a second time
        // holds.
        world.state.usdtAh = PSM_DEPOSIT;
        world.state.dispatchUsdt = DISPATCH_ASSET;
        const held = await caught(attempt());
        expect(held).toBeInstanceOf(FundingHeldError);
        expect(held).toMatchObject({
            kind: "rejected",
            reason: "psm batch: WithdrawAsset failed with FailedToTransactAsset",
        });
        expect(state).toMatchObject({ attempts: 2, rejections: 2, psmRefusals: 0 });
    });

    it("pays a charge above the priced fee from the fee's margin: the batch lands and the account stands", async () => {
        // The pool moves against the dispatch fee between the pricing and the block by all of
        // the margin kept for it.
        const world = fundedPsm({ arrivalAfterReads: 1 });
        const state = freshTickState();
        const run = await drivePsm(world, 3, state, {
            onBeforeSubmit: () => {
                world.state.dispatchUsdt += DISPATCH_MARGIN;
            },
        });
        expect(run.steps).toEqual(["convert", "done"]);
        expect(state).toMatchObject({ attempts: 1, rejections: 0, xcmSubmitted: true });
        expect(world.state.cashOnPeople).toBe(PSM_LANDED);
        // The margin is gone, and the min_balance and the refund are whole.
        expect(world.state.usdtAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET);
    });
});

describe("tickOnce on the pool tier fed with an asset", () => {
    const driveAsset = (
        world: Driveable,
        ticks: number,
        state: TickState = freshTickState(),
        overrides: Partial<TickInput> = {},
    ) => drive(world, ticks, state, ASSET_POOL, ASSET_TERMS, overrides);
    /** The CASH `assetIn` buys through both scripted pools at the sizing-time rates. */
    const cashForAsset = (assetIn: bigint) => (((assetIn * QUOTED) / ASSET_QUOTED) * BUY) / QUOTED;

    it("exchanges the USDC twice and sends the CASH one tick at a time: program, arrival, done", async () => {
        const world = scriptedAssetPoolWorld({ arrivalAfterReads: 2 });
        const idle = await driveAsset(world, 1);
        expect(idle.steps).toEqual(["await-deposit"]);
        expect(idle.state.fundsSeenAt).toBeNull();

        world.state.assetAh = ASSET_DEPOSIT;
        const run = await driveAsset(world, 6, idle.state);
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true });
        // Everything the dispatch fee with its margin and the held-back USDC leave is exchanged:
        // the plain quote.
        const spend = ASSET_DEPOSIT - DISPATCH_KEPT - HELD_BACK;
        expect(spend).toBe(ASSET_QUOTED);
        expect(world.state.cashOnPeople).toBe(cashForAsset(spend) - BUFFER);
        // The account keeps the min_balance, which kept it alive, the unspent part of the fee
        // allowance the program deposited back, and the dispatch fee's margin.
        expect(world.state.assetAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);

        const [tx] = world.state.txs;
        const args = tx!.args;
        const withdrawn = instruction(args, "WithdrawAsset") as Fungible[];
        expect(withdrawn).toHaveLength(1);
        expect(withdrawn[0]!.fun.value).toBe(spend + ALLOWANCE);
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        expect(payFees.id).toEqual(USDC);
        expect(payFees.fun.value).toBe(ALLOWANCE);
        const [first, second] = exchangesOf(args);
        expect((first!.give.value as Fungible[])[0]!.fun.value).toBe(spend);
        // The first floor is the quote less the slippage `drive` passes, the second the
        // requirement itself.
        expect(first!.want[0]!.fun.value).toBe(
            (((spend * QUOTED) / ASSET_QUOTED) * 9_800n) / 10_000n,
        );
        expect(second!.give.type).toBe("Wild");
        expect(second!.want[0]!.fun.value).toBe(BUY);
        expect(args.message.value.map((step) => step.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "ExchangeAsset",
            "ExchangeAsset",
            "InitiateTransfer",
            "RefundSurplus",
            "DepositAsset",
        ]);
        expect(transferOf(args).remote_fees.value.value[0]!.fun.value).toBe(EARMARK);
        expect(args.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        // The dispatch fee is charged in USDC, the one thing the account holds.
        expect(tx!.options).toEqual({ mortality: MORTALITY, asset: USDC });
    });

    it("prices the delivery fee for the account's whole balance going into the asset pool", async () => {
        // A pool of one USDC, so the allowance shows which amount the estimate was given: the
        // whole balance, not the spend or the quote.
        const reserve = 1_000_000n;
        const deposit = ASSET_DEPOSIT + 1_000_000n;
        const world = scriptedAssetPoolWorld({ arrivalAfterReads: 1, assetReserve: reserve });
        world.state.assetAh = deposit;
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        const allowance = withFeeMargin(
            LOCAL_ASSET + pricedAfterSpend(DELIVERY_QUOTED, reserve, deposit),
        );
        // Priced on the spend instead, the allowance would come out lower.
        const spend = deposit - DISPATCH_ASSET - MIN_BALANCE - allowance;
        expect(allowance).toBeGreaterThan(
            withFeeMargin(LOCAL_ASSET + pricedAfterSpend(DELIVERY_QUOTED, reserve, spend)),
        );
        const payFees = (instruction(world.state.txs[0]!.args, "PayFees") as { asset: Fungible })
            .asset;
        expect(payFees.fun.value).toBe(allowance);
    });

    it("gates on the two-hop quote, then on the sized deposit: short of the bare swap waits without the fee reads", async () => {
        const world = scriptedAssetPoolWorld();
        world.state.assetAh = ASSET_QUOTED - 1n;
        expect((await driveAsset(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBe(0);
        // From the bare swap up the fees are priced, and the sized deposit is what is waited for.
        world.state.assetAh = ASSET_QUOTED;
        expect((await driveAsset(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBeGreaterThan(0);
        world.state.assetAh = ASSET_DEPOSIT - 1n;
        expect((await driveAsset(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toEqual([]);
        world.state.assetAh = ASSET_DEPOSIT;
        expect((await driveAsset(world, 1)).steps).toEqual(["convert"]);
    });

    it("holds the gate at the deposit the top-up was sized at: the native rising since does not raise it, nor its falling lower it", async () => {
        // The fees in the deposit are priced through the USDC pool. The native gains a twentieth
        // before the deposit arrives, and pricing them again would leave the deposit short.
        const moved = DISPATCH_ASSET + DISPATCH_ASSET / 20n;
        const live = assetDepositNeeded(ASSET_QUOTED, {
            dispatchExternal: moved,
            localExternal: LOCAL_ASSET,
            deliveryExternal: DELIVERY_ASSET,
            minBalanceExternal: MIN_BALANCE,
        });
        expect(live).toBeGreaterThan(ASSET_DEPOSIT);

        const world = fundedAssetPool({ arrivalAfterReads: 1 });
        world.state.dispatchAsset = moved;
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The margin gave up what the rise took, and what the target takes is still exchanged.
        const [first] = exchangesOf(world.state.txs[0]!.args);
        expect((first!.give.value as Fungible[])[0]!.fun.value).toBe(ASSET_QUOTED);

        // Nor does the native falling lower it: the sized figure is what the buyer was asked.
        const short = scriptedAssetPoolWorld();
        short.state.dispatchAsset = DISPATCH_ASSET / 2n;
        short.state.assetAh = ASSET_DEPOSIT - 1n;
        expect((await driveAsset(short, 1)).steps).toEqual(["await-deposit"]);
        expect(short.state.txs).toEqual([]);
    });

    it("gates on the live figure once part of the target is on People, where the sized deposit covers more than is still owed", async () => {
        // An amount the scripted pools price to the unit. They round every quote down, where a
        // pool rounds what it asks for up.
        const onPeople = 2_040_000n;
        const owed = BUY - onPeople;
        // The plain two-hop quote for what is still owed, at the scripted rates.
        const quoted = (((owed * QUOTED) / BUY) * ASSET_QUOTED) / QUOTED;
        const needed = quoted + BEYOND_SPEND;
        expect(needed).toBeLessThan(ASSET_DEPOSIT);

        const world = scriptedAssetPoolWorld({ arrivalAfterReads: 1 });
        world.state.cashOnPeople = onPeople;
        world.state.assetAh = needed - 1n;
        expect((await driveAsset(world, 1)).steps).toEqual(["await-deposit"]);
        world.state.assetAh = needed;
        const run = await driveAsset(world, 3);
        expect(run.steps).toEqual(["convert", "done"]);
        // The second exchange's floor is what is still owed.
        expect(exchangesOf(world.state.txs[0]!.args)[1]!.want[0]!.fun.value).toBe(owed);
    });

    it("converts everything the account holds; the surplus lands as extra CASH", async () => {
        const deposit = ASSET_DEPOSIT + 1_000_000n;
        const world = scriptedAssetPoolWorld({ arrivalAfterReads: 1 });
        world.state.assetAh = deposit;
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        const spend = deposit - DISPATCH_KEPT - HELD_BACK;
        const [first, second] = exchangesOf(world.state.txs[0]!.args);
        expect((first!.give.value as Fungible[])[0]!.fun.value).toBe(spend);
        // With a surplus the second exchange is held to its own quote less the slippage, so the
        // surplus converts at the quoted price too.
        expect(second!.want[0]!.fun.value).toBe((cashForAsset(spend) * 9_800n) / 10_000n);
        expect(second!.want[0]!.fun.value).toBeGreaterThan(BUY);
        expect(world.state.assetAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN);
        expect(world.state.cashOnPeople).toBe(cashForAsset(spend) - BUFFER);
    });

    it("retries a second exchange that missed the floor a surplus raised, without counting it towards the hold", async () => {
        const world = scriptedAssetPoolWorld({ cashAtSubmitBps: 10_300n, arrivalAfterReads: 1 });
        world.state.assetAh = ASSET_DEPOSIT + 1_000_000n;
        const state = freshTickState();
        const attempt = () => driveAsset(world, 2, state, { maxProgramRejections: 1 });
        const missed = await attempt().catch((e: unknown) => e);
        expect(missed).not.toBeInstanceOf(FundingHeldError);
        expect(missed).toMatchObject({
            message: "asset program dispatch rejected: ExchangeAsset #2 failed with NoDeal",
        });
        expect(state).toMatchObject({ rejections: 0, lastRejection: null });

        // The pool stays where it moved to: the next tick takes a fresh quote and converts.
        world.state.cashAtSubmitBps = undefined;
        expect((await attempt()).steps).toEqual(["convert", "done"]);
    });

    it("converts a deposit asked with headroom after the CASH pool moved 0.8% against it, fails before the submit past the headroom, and waits at the gate far past it", async () => {
        const asked = withHeadroom(ASSET_QUOTED, 200n) + BEYOND_SPEND;
        const world = scriptedAssetPoolWorld({ arrivalAfterReads: 1 });
        world.state.assetAh = asked;
        world.state.priceBps = 10_080n;
        expect((await driveAsset(world, 3)).steps).toEqual(["convert", "done"]);

        // Past the headroom the deposit still clears the sized figure, and what it buys is under
        // the target: nothing is sent or spent until the price comes back.
        const past = scriptedAssetPoolWorld();
        past.state.assetAh = asked;
        past.state.priceBps = 10_300n;
        const state = freshTickState();
        await expect(driveAsset(past, 1, state)).rejects.toThrow(
            /pool quote \d+ for the spend is below the target 5100000; waiting for the price/,
        );
        expect(past.state.txs).toEqual([]);
        expect(past.state.assetAh).toBe(asked);
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });

        // Further still, the plain quote for the target is more than the deposit: the run waits.
        past.state.priceBps = 11_000n;
        expect((await driveAsset(past, 1, state)).steps).toEqual(["await-deposit"]);
        past.state.priceBps = 10_000n;
        expect((await driveAsset(past, 1, state)).steps).toEqual(["convert"]);
    });

    it("fails the tick, with nothing sent, when either pool gives no price for what the deposit converts", async () => {
        for (const noPool of ["asset", "cash"] as const) {
            const world = fundedAssetPool({ noPool });
            const state = freshTickState();
            const error = await driveAsset(world, 1, state).catch((e: unknown) => e);
            expect(error).toBeInstanceOf(NoPoolPriceError);
            expect(error).toMatchObject({ message: "no pool prices what the deposit converts" });
            expect(world.state.txs).toEqual([]);
            expect(world.state.assetAh).toBe(ASSET_DEPOSIT);
            expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });
        }
    });

    it("waits without submitting when the CASH pool moves past the target between the gate and the submit", async () => {
        // The gate admits the deposit, then the pool moves: what the spend buys comes back under
        // the target, so the tick fails before the submit and nothing is spent.
        const world = fundedAssetPool();
        const state = freshTickState();
        const quotes = world.api.apis.AssetConversionApi;
        const quoteAtFlatPrice = quotes.quote_price_tokens_for_exact_tokens;
        quotes.quote_price_tokens_for_exact_tokens = async (...args) => {
            const quoted = await quoteAtFlatPrice(...args);
            world.state.priceBps = 10_600n;
            return quoted;
        };
        const waiting = await caught(driveAsset(world, 1, state));
        expect(waiting).toBeInstanceOf(FundingPriceError);
        expect((waiting as Error).message).toMatch(
            /pool quote \d+ for the spend is below the target 5100000; waiting for the price/,
        );
        expect(world.state.txs).toEqual([]);
        expect(world.state.assetAh).toBe(ASSET_DEPOSIT);
        expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });

        quotes.quote_price_tokens_for_exact_tokens = quoteAtFlatPrice;
        world.state.priceBps = 10_000n;
        expect((await driveAsset(world, 1, state)).steps).toEqual(["convert"]);
    });

    it("a program rejected at inclusion leaves the asset less the dispatch fee, and the count of rejections starts over once one lands", async () => {
        // The asset buys less native, past the first floor, inside the program's own block.
        const world = fundedAssetPool({ assetAtSubmitBps: 10_600n, arrivalAfterReads: 1 });
        const state = freshTickState();
        await expect(driveAsset(world, 1, state)).rejects.toThrow(
            /asset program dispatch rejected: ExchangeAsset #1 failed with NoDeal/,
        );
        expect(world.state.assetAh).toBe(ASSET_DEPOSIT - DISPATCH_ASSET);
        expect(state).toMatchObject({
            attempts: 1,
            xcmSubmitted: false,
            rejections: 1,
            lastRejection: "ExchangeAsset #1 failed with NoDeal",
        });

        // Back at the sizing rate, the deposit is short of the sized figure by the fee, so the
        // run waits for more.
        world.state.assetAtSubmitBps = undefined;
        world.state.assetBps = 10_000n;
        expect((await driveAsset(world, 1, state)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toHaveLength(1);
        // The fee is made up: the next tick converts.
        world.state.assetAh += DISPATCH_ASSET;
        const retry = await driveAsset(world, 4, state);
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(state).toMatchObject({
            attempts: 2,
            xcmSubmitted: true,
            rejections: 0,
            lastRejection: null,
        });
    });

    it("holds the first exchange to the slippage the caller gives: a move inside it fills, one past it is rejected", async () => {
        // The asset buys 5.7% less native in the program's own block. The deposit carries enough
        // beyond the quote for the target to clear either way, so only the first floor decides.
        const deposit = ASSET_DEPOSIT + 100_000n;
        const spend = deposit - DISPATCH_KEPT - HELD_BACK;
        const quoted = (spend * QUOTED) / ASSET_QUOTED;
        for (const [slippageBps, fills] of [
            [700n, true],
            [500n, false],
        ] as const) {
            const world = scriptedAssetPoolWorld({
                assetAtSubmitBps: 10_600n,
                arrivalAfterReads: 1,
            });
            world.state.assetAh = deposit;
            const run = caught(driveAsset(world, 3, freshTickState(), { slippageBps }));
            if (fills) {
                expect(await run).toMatchObject({ steps: ["convert", "done"] });
            } else {
                expect(await run).toMatchObject({
                    message: "asset program dispatch rejected: ExchangeAsset #1 failed with NoDeal",
                });
            }
            const [first] = exchangesOf(world.state.txs[0]!.args);
            expect(first!.want[0]!.fun.value).toBe((quoted * (10_000n - slippageBps)) / 10_000n);
        }
    });

    it("prices the dispatch fee on the program it sends, and builds it again when the estimate priced short", async () => {
        // The estimate's probe is shorter than the program and prices the dispatch 25 units
        // short. The tick prices the program itself and carves it again for that fee.
        const world = fundedAssetPool({
            dispatchOnProgram: DISPATCH_ASSET + 25n,
            arrivalAfterReads: 1,
        });
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The estimate's probe and the first carve are each priced as carved from the whole
        // deposit: the fee has a part per byte, and an amount's encoding grows with the amount.
        expect(world.state.priced).toEqual([
            ASSET_DEPOSIT - MIN_BALANCE,
            ASSET_DEPOSIT - DISPATCH_KEPT - MIN_BALANCE,
        ]);
        // The margin gives up the 25 units, so the program still exchanges what the target takes.
        const [tx] = world.state.txs;
        expect((instruction(tx!.args, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            ASSET_QUOTED + ALLOWANCE,
        );
        // The charge matched what was priced: the account keeps its min_balance, the unspent
        // allowance and what the fee left of its margin.
        expect(world.state.assetAh).toBe(
            MIN_BALANCE + ALLOWANCE - FEES_ASSET + DISPATCH_MARGIN - 25n,
        );
    });

    it("a charge above what was kept sweeps the remainder into the holding: the transfer names the CASH, and the refund revives the account", async () => {
        const unspent = ALLOWANCE - FEES_ASSET;
        const world = fundedAssetPool({
            dispatchAtSubmit: DISPATCH_KEPT + unspent - 2n,
            arrivalAfterReads: 1,
        });
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        const transfer = transferOf(world.state.txs[0]!.args) as unknown as {
            assets: Array<{ value: { value: unknown } }>;
        };
        expect(transfer.assets[0]!.value.value).toEqual({
            type: "AllOf",
            value: { id: CASH, fun: { type: "Fungible", value: undefined } },
        });
        // Under min_balance after the charge: the withdrawal swept the rest into the holding, the
        // transfer left it there, and the refund brought it back with the unspent allowance.
        expect(world.state.assetAh).toBe(MIN_BALANCE + 2n);
    });

    it("pays a charge above the priced fee from the fee's margin, with nothing swept", async () => {
        const world = fundedAssetPool({ dispatchAtSubmit: DISPATCH_KEPT, arrivalAfterReads: 1 });
        const run = await driveAsset(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.cashOnPeople).toBe(SETTLE);
        // The margin is gone, and the min_balance and the unspent allowance are whole.
        expect(world.state.assetAh).toBe(MIN_BALANCE + ALLOWANCE - FEES_ASSET);
    });

    it("does not submit a program either chain refuses or that would trap or land short, with nothing spent", async () => {
        const refusals: Array<[Parameters<typeof scriptedAssetPoolWorld>[0], RegExp]> = [
            [
                { assetHubDryRunError: "FeesNotMet" },
                /not submitted: Asset Hub rejects the program: InitiateTransfer failed with FeesNotMet/,
            ],
            [
                { peopleDryRunError: "TooExpensive" },
                /not submitted: the forwarded program fails on People with TooExpensive/,
            ],
            [{ trapOnAssetHub: 7n }, /not submitted: the program would trap 7 on Asset Hub/],
            [{ trapOnPeople: 9n }, /not submitted: the program would trap 9 on People/],
            [
                { remoteFee: BUFFER * 3n },
                /not submitted: only \d+ of 5000000 underlying would reach the beneficiary on People/,
            ],
        ];
        for (const [opts, reason] of refusals) {
            const world = fundedAssetPool(opts);
            const state = freshTickState();
            await expect(driveAsset(world, 1, state)).rejects.toThrow(reason);
            expect(world.state.txs).toEqual([]);
            expect(world.state.assetAh).toBe(ASSET_DEPOSIT);
            expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });
        }
    });

    it("takes what went out from the inclusion's events, where the asset's pool filled better than the dry run saw, and finds the trap by it", async () => {
        // The asset buys 1% more native in the program's own block than at the dry run, which is
        // further from the dry run's figure than a trap scan reaches.
        const world = fundedAssetPool({ assetAtSubmitBps: 9_900n, trapOnLanding: true });
        const state = freshTickState();
        expect((await driveAsset(world, 1, state)).steps).toEqual(["convert"]);
        const sent = world.state.trapped! + CHARGED_BEFORE_TRAP;
        expect(state.sentToPeople).toBe(sent);
        const atDryRun = cashForAsset(ASSET_DEPOSIT - DISPATCH_KEPT - HELD_BACK);
        expect(sent - atDryRun).toBeGreaterThan(trapScanSpan(state.peopleFeeCash));

        const error = await caught(driveAsset(world, 1, state));
        expect(error).toBeInstanceOf(FundingTrappedError);
        expect(error).toMatchObject({ amount: world.state.trapped, claimerHex: BENEFICIARY_HEX });
        expect(world.state.txs.map((tx) => tx.call)).toEqual(["convert"]);
    });

    it("runs the same program from USDt, reading and paying under USDt's own id", async () => {
        const world = scriptedAssetPoolWorld({ asset: USDT, arrivalAfterReads: 1 });
        world.state.assetAh = ASSET_DEPOSIT;
        const fedWithUsdt: ConversionRoute = { tier: "pool", external: USDT };
        const run = await drive(world, 4, freshTickState(), fedWithUsdt, ASSET_TERMS);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.txs[0]!.options).toEqual({ mortality: MORTALITY, asset: USDT });
    });
});

describe("tickOnce on the direct tier", () => {
    const driveDirect = (
        world: Driveable,
        ticks: number,
        state: TickState = freshTickState(),
        overrides: Partial<TickInput> = {},
    ) => drive(world, ticks, state, DIRECT, DIRECT_TERMS, overrides);

    it("sends the CASH with no exchange one tick at a time: program, arrival, done", async () => {
        const world = scriptedDirectWorld({ arrivalAfterReads: 2 });
        const idle = await driveDirect(world, 1);
        expect(idle.steps).toEqual(["await-deposit"]);
        expect(idle.state.fundsSeenAt).toBeNull();

        world.state.cashAh = DIRECT_DEPOSIT;
        const run = await driveDirect(world, 6, idle.state);
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
        expect(run.txs).toEqual(["convert"]);
        expect(run.state).toMatchObject({ attempts: 1, xcmSubmitted: true });
        // Everything the dispatch fee with its margin and the held-back part leave is sent: the
        // target with its buffer.
        const send = DIRECT_DEPOSIT - DISPATCH_CASH_KEPT - HELD_BACK_CASH;
        expect(send).toBe(BUY);
        expect(world.state.cashOnPeople).toBe(send - BUFFER);
        // The account keeps the min_balance, the unspent part of the fee allowance and the
        // dispatch fee's margin.
        expect(world.state.cashAh).toBe(
            MIN_BALANCE_CASH + ALLOWANCE - FEES_ASSET + DISPATCH_CASH_MARGIN,
        );

        const [tx] = world.state.txs;
        const args = tx!.args;
        expect(args.message.value.map((step) => step.type)).toEqual([
            "WithdrawAsset",
            "PayFees",
            "InitiateTransfer",
            "RefundSurplus",
            "DepositAsset",
        ]);
        expect((instruction(args, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            send + ALLOWANCE,
        );
        const payFees = (instruction(args, "PayFees") as { asset: Fungible }).asset;
        expect(payFees.id).toEqual(CASH);
        expect(payFees.fun.value).toBe(ALLOWANCE);
        expect(transferOf(args).remote_fees.value.value[0]!.fun.value).toBe(EARMARK);
        expect(args.max_weight).toEqual({ ref_time: 1_000_000n, proof_size: 1_000n });
        // The dispatch fee is charged in CASH, the one thing the account holds.
        expect(tx!.options).toEqual({ mortality: MORTALITY, asset: CASH });
    });

    it("gates on the target, then on the sized deposit: short of the bare target waits without the fee reads", async () => {
        const world = scriptedDirectWorld();
        world.state.cashAh = BUY - 1n;
        expect((await driveDirect(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBe(0);
        // From the bare target up the fees are priced, and the sized deposit is what is waited for.
        world.state.cashAh = BUY;
        expect((await driveDirect(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBeGreaterThan(0);
        world.state.cashAh = DIRECT_DEPOSIT - 1n;
        expect((await driveDirect(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toEqual([]);
        world.state.cashAh = DIRECT_DEPOSIT;
        expect((await driveDirect(world, 1)).steps).toEqual(["convert"]);
    });

    it("holds the gate at the deposit the top-up was sized at: the native rising since does not raise it, nor its falling lower it", async () => {
        // The fees in the deposit are priced through CASH's own pool with the native. The native
        // gains a twentieth before the deposit arrives, and pricing them again would leave the
        // deposit short.
        const moved = DISPATCH_CASH + DISPATCH_CASH / 20n;
        const live = assetDepositNeeded(BUY, {
            dispatchExternal: moved,
            localExternal: LOCAL_ASSET,
            deliveryExternal: DELIVERY_ASSET,
            minBalanceExternal: MIN_BALANCE_CASH,
        });
        expect(live).toBeGreaterThan(DIRECT_DEPOSIT);

        const world = fundedDirect({ arrivalAfterReads: 1 });
        world.state.dispatchCash = moved;
        const run = await driveDirect(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The margin gave up what the rise took, and the target still landed.
        expect(world.state.cashOnPeople).toBe(SETTLE);

        // Nor does the native falling lower it: the sized figure is what the buyer was asked.
        const short = scriptedDirectWorld();
        short.state.dispatchCash = DISPATCH_CASH / 2n;
        short.state.cashAh = DIRECT_DEPOSIT - 1n;
        expect((await driveDirect(short, 1)).steps).toEqual(["await-deposit"]);
        expect(short.state.txs).toEqual([]);
    });

    it("gates on the live figure once part of the target is on People, where the sized deposit covers more than is still owed", async () => {
        const onPeople = 2_000_000n;
        const owed = BUY - onPeople;
        const needed = owed + BEYOND_SEND;

        const world = scriptedDirectWorld({ arrivalAfterReads: 1 });
        world.state.cashOnPeople = onPeople;
        world.state.cashAh = owed - 1n;
        expect((await driveDirect(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.assetReads).toBe(0);
        world.state.cashAh = needed - 1n;
        expect((await driveDirect(world, 1)).steps).toEqual(["await-deposit"]);
        world.state.cashAh = needed;
        const run = await driveDirect(world, 3);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.cashOnPeople).toBe(
            onPeople + needed - DISPATCH_CASH_KEPT - HELD_BACK_CASH - BUFFER,
        );
    });

    it("sends everything the account holds; the surplus lands as extra CASH", async () => {
        const deposit = DIRECT_DEPOSIT + 1_000_000n;
        const world = scriptedDirectWorld({ arrivalAfterReads: 1 });
        world.state.cashAh = deposit;
        const run = await driveDirect(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.cashOnPeople).toBe(
            deposit - DISPATCH_CASH_KEPT - HELD_BACK_CASH - BUFFER,
        );
        expect(world.state.cashAh).toBe(
            MIN_BALANCE_CASH + ALLOWANCE - FEES_ASSET + DISPATCH_CASH_MARGIN,
        );
    });

    it("prices the dispatch fee on the program it sends, and builds it again when the estimate priced short", async () => {
        const world = fundedDirect({
            dispatchOnProgram: DISPATCH_CASH + 25n,
            arrivalAfterReads: 1,
        });
        const run = await driveDirect(world, 4);
        expect(run.steps).toEqual(["convert", "done"]);
        // The estimate's probe and the first carve are each priced as carved from the whole
        // deposit: the fee has a part per byte, and an amount's encoding grows with the amount.
        expect(world.state.priced).toEqual([
            DIRECT_DEPOSIT - MIN_BALANCE_CASH,
            DIRECT_DEPOSIT - DISPATCH_CASH_KEPT - MIN_BALANCE_CASH,
        ]);
        // The margin gives up the 25 units, so the program still sends the target with its buffer.
        const [tx] = world.state.txs;
        expect((instruction(tx!.args, "WithdrawAsset") as Fungible[])[0]!.fun.value).toBe(
            BUY + ALLOWANCE,
        );
        expect(world.state.cashAh).toBe(
            MIN_BALANCE_CASH + ALLOWANCE - FEES_ASSET + DISPATCH_CASH_MARGIN - 25n,
        );
    });

    it("a program rejected at inclusion leaves the CASH less the dispatch fee and counts as a paid rejection; the run waits for the fee to be made up, then sends", async () => {
        // The chain charges more than was kept out, past the min_balance too: the program asks
        // for more than the account still holds and fails at its first instruction.
        const charge = DISPATCH_CASH_KEPT + MIN_BALANCE_CASH + 1n;
        const world = fundedDirect({ dispatchAtSubmit: charge, arrivalAfterReads: 1 });
        const state = freshTickState();
        await expect(driveDirect(world, 1, state)).rejects.toThrow(
            /direct program dispatch rejected: WithdrawAsset failed with FailedToTransactAsset/,
        );
        expect(world.state.cashAh).toBe(DIRECT_DEPOSIT - charge);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, rejections: 1 });

        // Short of the sized figure by the fee, the run waits for more.
        expect((await driveDirect(world, 1, state)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toHaveLength(1);
        // The fee is made up and the chain charges what was priced: the next tick sends.
        world.state.cashAh += charge;
        world.state.dispatchAtSubmit = undefined;
        const retry = await driveDirect(world, 3, state);
        expect(retry.steps).toEqual(["convert", "done"]);
        expect(state).toMatchObject({ attempts: 2, rejections: 0 });
    });

    it("pays a charge above the priced fee from the fee's margin", async () => {
        const world = fundedDirect({ dispatchAtSubmit: DISPATCH_CASH_KEPT, arrivalAfterReads: 1 });
        const run = await driveDirect(world, 3);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(world.state.cashOnPeople).toBe(SETTLE);
        // The margin is gone, and the min_balance and the unspent allowance are whole.
        expect(world.state.cashAh).toBe(MIN_BALANCE_CASH + ALLOWANCE - FEES_ASSET);
    });

    it("does not submit a program People refuses or that would land short, with nothing spent", async () => {
        const refusals: Array<[Parameters<typeof scriptedDirectWorld>[0], RegExp]> = [
            [
                { peopleDryRunError: "TooExpensive" },
                /not submitted: the forwarded program fails on People with TooExpensive/,
            ],
            [
                { remoteFee: BUFFER * 3n },
                /not submitted: only \d+ of 5000000 underlying would reach the beneficiary on People/,
            ],
        ];
        for (const [opts, reason] of refusals) {
            const world = fundedDirect(opts);
            const state = freshTickState();
            await expect(driveDirect(world, 1, state)).rejects.toThrow(reason);
            expect(world.state.txs).toEqual([]);
            expect(world.state.cashAh).toBe(DIRECT_DEPOSIT);
            expect(state).toMatchObject({ attempts: 0, xcmSubmitted: false });
        }
    });

    it("finds the CASH the program left in People's trap from what the dry run received, whatever the fee's own swaps say", async () => {
        const world = fundedDirect({ trapOnLanding: true });
        const state = freshTickState();
        expect((await driveDirect(world, 1, state)).steps).toEqual(["convert"]);
        // Nothing is exchanged, so the inclusion's events hold only the fee's swaps, the unused
        // part swapped back into CASH among them. What went out is what the program was built
        // to send.
        const sent = DIRECT_DEPOSIT - DISPATCH_CASH_KEPT - HELD_BACK_CASH;
        expect(state.sentToPeople).toBe(sent);
        expect(state.peopleFeeCash).toBe(BUFFER);
        const error = await caught(driveDirect(world, 1, state));
        expect(error).toBeInstanceOf(FundingTrappedError);
        expect(error).toMatchObject({
            amount: sent - CHARGED_BEFORE_TRAP,
            claimerHex: BENEFICIARY_HEX,
        });
        expect(world.state.txs.map((tx) => tx.call)).toEqual(["convert"]);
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
        /funding program submit: Transaction timed out after 0.02s/,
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
    it("resolves every tier's submit at inclusion as prepared then converted, and lets the watch go once it reported finality", async () => {
        const tiers: Array<
            [Driveable & { nonce: { latest: number } }, ConversionRoute, ConversionTerms]
        > = [
            [funded(), POOL, NATIVE_TERMS],
            [fundedPsm({ arrivalAfterReads: 1 }), PSM, PSM_TERMS],
            [fundedAssetPool({ arrivalAfterReads: 1 }), ASSET_POOL, ASSET_TERMS],
            [fundedDirect({ arrivalAfterReads: 1 }), DIRECT, DIRECT_TERMS],
        ];
        for (const [world, route, terms] of tiers) {
            const facts: ConversionFact[] = [];
            const reported: unknown[] = [];
            const run = await drive(world, 3, freshTickState(), route, terms, {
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
                { open: false, finalityReported: true },
            ]);
            expect(world.nonce.latest).toBe(1);
        }
    });

    it("carries 1% of what is bought as the destination fee allowance where that is more than the buffer, on every tier", async () => {
        // A buffer under 1% of the amount, so the allowance is not the buffer itself.
        const buffer = 20_000n;
        const native = scriptedWorld({ remoteFee: buffer });
        native.state.nativeAh = MAX_IN + KEEP;
        const tiers: Array<
            [
                Driveable & { state: { txs: Array<{ args: ExecuteArgs }> } },
                ConversionRoute,
                ConversionTerms,
            ]
        > = [
            [native, POOL, NATIVE_TERMS],
            [fundedPsm({ remoteFee: buffer }), PSM, PSM_TERMS],
            [fundedAssetPool({ remoteFee: buffer }), ASSET_POOL, ASSET_TERMS],
            [fundedDirect({ remoteFee: buffer }), DIRECT, DIRECT_TERMS],
        ];
        for (const [world, route, terms] of tiers) {
            const sized = { ...terms, remoteFeeBuffer: buffer };
            expect((await drive(world, 1, freshTickState(), route, sized)).steps).toEqual([
                "convert",
            ]);
            const earmark = transferOf(world.state.txs[0]!.args).remote_fees.value.value[0]!;
            expect(earmark.fun.value).toBe((SETTLE + buffer) / 100n);
        }
    });

    it("is done at People's best block before either chain finalizes, and keeps the record of the submit, unsettled, until Asset Hub does", async () => {
        const world = funded({ arrivalAfterReads: 1 });
        world.chain.finalityHeld = true;
        world.people.finalityHeld = true;
        const state = freshTickState();
        const run = await drive(world, 2, state);
        expect(run.steps).toEqual(["convert", "done"]);
        expect(run.settled).toEqual([false, false]);
        // The finalized People block was never asked, and does not show the CASH yet.
        expect(world.people.reads).not.toContain("finalized");
        expect(await world.people.read(ACCOUNT, "finalized")).toBe(0n);
        expect(state).toMatchObject({
            xcmSubmitted: true,
            nonceAtSubmit: 0,
            inclusionBlock: INCLUSION_BLOCK,
        });

        // Done again once the chain is final, with the record let go, and settled.
        world.chain.finalize();
        const final = await drive(world, 1, state);
        expect(final.steps).toEqual(["done"]);
        expect(final.settled).toEqual([true]);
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
        // A done the chain may still take back is not settled.
        expect(first.settled).toEqual([false, false]);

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
        expect(world.state.txs).toHaveLength(1);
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

    it("fails on an invalid transaction with the chain's own reason in the cause, leaving the submit owed an answer", async () => {
        const invalid = new InvalidTxError({ type: "Invalid", value: { type: "Stale" } });
        const world = funded({ invalidTx: invalid });
        const state = freshTickState();
        const error = await drive(world, 1, state).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CashConversionError);
        expect((error as Error).message).toBe(
            "funding program submit: Transaction failed before inclusion: Invalid.Stale",
        );
        const { cause } = error as Error;
        expect(cause).toBeInstanceOf(TxValidityError);
        expect((cause as TxValidityError).reason).toBe(invalid.error);
        expect(world.nonce.latest).toBe(0);
        expect(world.state.txs[0]!.watch.open).toBe(false);
        expect(state).toMatchObject({ attempts: 1, xcmSubmitted: false, nonceAtSubmit: 0 });
    });

    it("reports a program the chain rejected in a block as answered, not as converted, and keeps none of its figures", async () => {
        const world = funded({ rejectSubmits: 1 });
        const state = freshTickState();
        const facts: ConversionFact[] = [];
        const reported: unknown[] = [];
        await expect(
            withOverrides(world, 1, state, {
                onConversion: (fact) => facts.push(fact),
                onTx: (info) => reported.push(info),
            }),
        ).rejects.toThrow(/funding program dispatch rejected/);
        const txHash = `0x${"1".padStart(64, "0")}`;
        expect(reported).toEqual([{ txHash, block: INCLUSION_BLOCK }]);
        expect(facts).toEqual([{ type: "prepared" }]);
        expect(state).toMatchObject({
            xcmSubmitted: false,
            nonceAtSubmit: null,
            sentToPeople: null,
            peopleFeeCash: null,
        });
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
        ).rejects.toThrow(/funding program submit: Transaction timed out after 0.02s/);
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

    it("with a claim registered, is not done until People holds more than before the send", async () => {
        // A claim makes any growth the arrival. No growth is still no arrival: done here would
        // report CASH delivered that is in flight.
        const world = funded({ arrivalAfterReads: 2 });
        const run = await withOverrides(world, 4, freshTickState(), { claimRegistered: true });
        expect(run.steps).toEqual(["convert", "await-arrival", "done"]);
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

    it("waits one unit short of the plain quote and the fee native, and converts at that figure", async () => {
        const world = scriptedWorld();
        world.state.nativeAh = QUOTED + KEEP - 1n;
        expect((await drive(world, 1)).steps).toEqual(["await-deposit"]);
        expect(world.state.txs).toEqual([]);

        world.state.nativeAh = QUOTED + KEEP;
        expect((await drive(world, 1)).steps).toEqual(["convert"]);
        // The fee native pays the program, and the quote buys exactly what is owed.
        const exchange = exchangeOf(world.state.txs[0]!.args);
        expect(exchange.give.value[0]!.fun.value).toBe(QUOTED);
        expect(exchange.want[0]!.fun.value).toBe(BUY);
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
        // The price is what the run waits for, and the error says so by its class.
        const waiting = await caught(drive(world, 1, state));
        expect(waiting).toBeInstanceOf(FundingPriceError);
        expect((waiting as Error).message).toMatch(/below the target/);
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
        // A share of nothing below the quote holds the exchange to the whole quote.
        expect(exchangeFloor(BUY, 10_000_000n, 0n)).toBe(10_000_000n);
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

    it("lets a move past that share fail at inclusion, and counts the miss towards the hold", async () => {
        const world = scriptedWorld({ priceAtSubmitBps: 10_300n });
        world.state.nativeAh = FUND;
        const state = freshTickState();
        await expect(drive(world, 1, state, POOL, NATIVE_TERMS, heldTo(200n))).rejects.toThrow(
            /NoDeal/,
        );
        // Rolled back whole: only the dispatch fee left the account.
        expect(world.state.nativeAh).toBe(FUND - DISPATCH);
        expect(state).toMatchObject({
            rejections: 1,
            lastRejection: "ExchangeAsset failed with NoDeal",
        });
    });
});

describe("a deposit that carries more than the target needs", () => {
    // With the target alone as the floor, whoever moved the pool around the exchange could keep
    // everything above it. The floor follows the quote instead, less the slippage share.
    it("fails at inclusion when the pool moves past the slippage share, and is retried without counting towards the hold", async () => {
        const world = scriptedWorld({ priceAtSubmitBps: 10_300n });
        world.state.nativeAh = FUND;
        const state = freshTickState();
        const attempt = () =>
            drive(world, 1, state, POOL, NATIVE_TERMS, { maxProgramRejections: 1 });
        const missed = await attempt().catch((e: unknown) => e);
        expect(missed).not.toBeInstanceOf(FundingHeldError);
        expect(missed).toMatchObject({
            message: "funding program dispatch rejected: ExchangeAsset failed with NoDeal",
        });
        // Rolled back whole: only the dispatch fee left the account.
        expect(world.state.nativeAh).toBe(FUND - DISPATCH);
        expect(state).toMatchObject({ rejections: 0, lastRejection: null });

        // The pool stays where it moved to: the next tick takes a fresh quote and converts.
        world.state.priceAtSubmitBps = undefined;
        expect((await attempt()).steps).toEqual(["convert"]);
    });

    it("fills when the pool moves by less than the slippage share", async () => {
        const world = scriptedWorld({ priceAtSubmitBps: 10_150n });
        world.state.nativeAh = FUND;
        expect((await drive(world, 1)).steps).toEqual(["convert"]);
    });
});
