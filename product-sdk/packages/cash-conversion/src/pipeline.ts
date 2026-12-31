// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The funding pipeline: converts the deposit delivered to the account on Asset Hub into CASH on
 * People with one transaction signed by the account, through the tier chosen at quote time
 * (route.ts) and never another. On the pool tier fed with the native, one program pays its own
 * fees in the native, exchanges the rest through the pool inside the XCM holding and sends the
 * result to the account's People address. On the PSM tier one batch mints CASH and sends it, its
 * fees paid in the external. The pool tier fed with an asset exchanges it for the native and the
 * native for CASH, its fees paid in the asset. On the direct tier the deposit is the CASH asset
 * itself, sent with nothing to exchange.
 *
 * EVERYTHING THE ACCOUNT HOLDS IS CONVERTED AND MOVED. The account serves one run, so anything
 * left behind is stranded. The program withdraws the whole deposit less its dispatch fee and
 * converts everything the fees leave. The target decides when to convert, never how much. What a
 * tier paid in an asset keeps back is that asset's min_balance, which the account must hold to
 * survive the program, and it stays there with the unspent fee allowance.
 *
 * THE CLOCK STARTS WHEN FUNDS ARE SEEN, not when the run does. Waiting for a deposit has no
 * natural bound, while the conversion after it does: a submitted program that never credits
 * People is a fault. A tick never ends a run for the time it has taken: `state.fundsSeenAt` is
 * when funds were first seen, and whoever drives the ticks ends a conversion that has not
 * credited People within a bound of its own.
 *
 * BALANCE-DRIVEN AND RE-ENTRANT. Every tick reads the two balances and performs the next step, so
 * a run resumed from saved state continues from the chain, never from memory. Nothing is bought
 * twice, because nothing convertible is left behind.
 *
 * FAILURE CONTAINMENT. A tick that fails is retried by calling it again. Only a shortfall on
 * arrival, a trap and a hold end a run. Before the program is paid for, both chains run it in a
 * dry run, and one that would fail, trap assets or land short is not submitted. A program
 * rejected at inclusion anyway rolls back whole and costs its dispatch fee, and the next tick
 * re-prices and retries while the deposit still clears the gate. On the pool tier fed with the
 * native it does while the headroom it was asked with covers the fee. On a tier whose gate is frozen, a deposit
 * asked at exactly the gate's figure is then short of it by the fee, and the run waits for more.
 * Chain reads are lazy: the gating quote or fee estimate only when the decision needs it, the dry
 * run only at the submitting step.
 *
 * THE SUBMIT WAITS FOR INCLUSION; THE ARRIVAL IS READ AT PEOPLE'S BEST BLOCK. The deposit is read
 * at Asset Hub's finalized block. The run is done as soon as People's best block holds the
 * target, and a shortfall, which ends the run, is confirmed at People's finalized block. A submit
 * whose answer was lost is settled from the chain. A best block can be replaced, so the block the
 * program landed in is kept, with its hash, until the chain is final past it: the finalized chain
 * holding another hash at that height means the program was dropped, and it goes out again. The
 * nonce cannot tell the two apart, since the conversion empties the account, the account is
 * reaped, and a reaped account's nonce starts over. A done run stays done while its block stands,
 * whatever has since been taken off People. Whoever drives the ticks keeps calling after a done
 * until that block is final, which a tick reports as settled, and takes the done back when the
 * block was dropped.
 *
 * A PSM REFUSAL IS RETRIED, THEN HELD. A mint the PSM refuses, the pair paused or the mint over
 * its ceiling, is tried again on the next tick, and the refusal numbered `maxPsmRefusals` over
 * the run stops it with FundingHeldError and the deposit still on the account. A refusal no wait
 * can clear, the swap refused as it was quoted, holds the run at once. Never the pool instead:
 * the tier was quoted, and converting at a rate that was not quoted is worse than waiting.
 *
 * THE SAME PAID REJECTION SEVERAL TIMES IN A ROW HOLDS THE RUN. After `maxProgramRejections`
 * rejections with the same answer the run is held with the deposit on the account. A different
 * answer, or a program that lands, starts the count over. A dry run's refusal costs nothing and
 * is not counted. Nor is an exchange into CASH that filled under a floor the slippage share
 * raised above the target: the pool moved under a surplus, and the next tick takes a fresh quote.
 *
 * A SURPLUS CONVERTS AT THE QUOTED PRICE. On the pool tiers the exchange into CASH must return the
 * target, or the pool's quote for what is converted less the slippage share where that is more.
 * With the target alone as the floor, whoever moved the pool around the exchange could keep
 * everything a deposit carries above what the target needs.
 *
 * AN ACCOUNT THE CHAIN KEEPS OPEN KEEPS ITS EXISTENTIAL DEPOSIT. The native deposit is what the
 * account can send (native-balance.ts). An account something holds a consumer reference on, a
 * holding of another asset for one, cannot be emptied, so the program withdraws what the chain
 * lets go and the existential deposit stays behind. Such a reference can land after a tick's read
 * and be gone by the next, so once the chain refused a withdrawal the deposit is read with the
 * existential deposit held back, whatever the account shows. The deposit asked for carries the
 * existential deposit and one more dispatch fee on top (sizing.ts), so it still clears the gate
 * then.
 *
 * THE DISPATCH FEE IS PRICED ON THE PROGRAM THAT GOES OUT. The fee grows with the transaction's
 * length, so a probe can price it short. The submit prices the program it sends and
 * builds it again when the figure moved. On the tiers that pay it in the deposit asset the fee's
 * margin stays on the account while the rest still covers the target (`convertibleOf`), so a
 * charge a little above the price is paid from the margin.
 *
 * A TRAP IS FOUND FROM STORAGE. The program names the account as the claimer of whatever it
 * leaves in People's holding. While the submit is in a block and People shows nothing arrived,
 * one read of People's traps says whether the CASH is there (trap.ts). FundingTrappedError then
 * ends the run as a recovery, and nothing is converted twice.
 */
import { TxDispatchError, submitAndWatch } from "@parity/product-sdk-tx";
import type { Result } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { AccountId } from "polkadot-api";
import { toHex } from "polkadot-api/utils";
import {
    type AssetHubDepositReads,
    type Location,
    NATIVE,
    type ReadOptions,
    quoteExactIn,
    quoteExactOut,
    readDeposit,
    sameLocation,
} from "./asset.js";
import { bounded } from "./bounded.js";
import type { CashTransfer } from "./cash-transfer.js";
import { describeDispatchError, psmRefusalKind } from "./dispatch-error.js";
import {
    CashConversionError,
    CashConversionInputError,
    FundingHeldError,
    FundingPriceError,
    FundingShortfallError,
    FundingTrappedError,
    NoPoolPriceError,
    ProgramRejectedError,
    attempt,
    okValue,
} from "./errors.js";
import {
    type AssetLegFees,
    type ExecuteArgs,
    type PeopleProgramApi,
    type ProgramTx,
    buildAssetFundingProgram,
    buildDirectFundingProgram,
    buildFundingProgram,
    convertibleOf,
    destinationEarmark,
    dryRunFundingProgram,
    estimateAssetProgramFees,
    estimateDirectProgramFees,
    estimateFundingProgramFees,
    priceDispatchFee,
} from "./funding-program.js";
import { type PeopleBalanceReads, peopleAssetBalance } from "./people.js";
import {
    type PsmBatch,
    buildPsmBatch,
    dryRunPsmBatch,
    estimatePsmBatchFees,
    psmMintOut,
    sizePsmMint,
} from "./psm-batch.js";
import {
    type AssetPoolRoute,
    type ConversionRoute,
    type PsmRoute,
    isAssetPoolRoute,
    routeAsset,
} from "./route.js";
import {
    type ConversionTerms,
    type SizingApi,
    assetDepositNeeded,
    psmDepositNeeded,
    quoteAssetForCash,
    quoteCashForAsset,
} from "./sizing.js";
import type { ConversionNetwork } from "./stack.js";
import { type PeopleCodecs, type PeopleTrapReads, findTrap, trapScanSpan } from "./trap.js";

/**
 * The event a successful transaction of each tier carries once it converted the deposit. A fee
 * paid in an asset other than the native is swapped through the pool as well, so on the PSM tier
 * only the mint counts, and on the pool tier only an exchange that ends in CASH. The direct tier
 * exchanges nothing: its successful send is the conversion.
 */
const CONVERSION_EVENT = {
    psm: { pallet: "Psm", name: "Minted" },
    pool: { pallet: "AssetConversion", name: "SwapCreditExecuted" },
    direct: null,
} satisfies Record<ConversionRoute["tier"], { pallet: string; name: string } | null>;

/**
 * Whether a swap's path, as the pool's event carries it, ends in CASH as Asset Hub keys it. A fee
 * paid in an asset is swapped to the native before the program and the unused part swapped back
 * after it, and neither of those ends in CASH.
 */
function swapEndsInCash(path: unknown, network: ConversionNetwork): boolean {
    const last: unknown = Array.isArray(path) ? path.at(-1) : undefined;
    const location: unknown = Array.isArray(last) ? last[0] : undefined;
    return sameLocation(location as Location, network.cash.location);
}

/** A transaction's event as papi decodes it: its pallet, then its name and what it carries. */
type DecodedEvent = { type: string; value: { type: string; value?: unknown } };

/** The pool's exchanges into CASH among an inclusion's events, in the order they ran. */
function exchangesIntoCash(events: readonly unknown[], network: ConversionNetwork) {
    const { pallet, name } = CONVERSION_EVENT.pool;
    return (events as readonly DecodedEvent[])
        .filter((event) => event.type === pallet && event.value.type === name)
        .map((event) => event.value.value as { path?: unknown; amount_out?: unknown })
        .filter((swap) => swapEndsInCash(swap?.path, network));
}

/**
 * Whether an inclusion converted the deposit: the transaction succeeded and its events hold the
 * tier's conversion event. An inclusion is a transaction's outcome in the block that included it:
 * whether its dispatch succeeded, and the events it emitted as papi decodes them.
 */
export function isConverted(
    route: ConversionRoute,
    network: ConversionNetwork,
    inclusion: { ok: boolean; events: readonly unknown[] },
): boolean {
    if (!inclusion.ok) return false;
    if (route.tier === "pool") return exchangesIntoCash(inclusion.events, network).length > 0;
    const expected = CONVERSION_EVENT[route.tier];
    return (
        expected === null ||
        (inclusion.events as readonly DecodedEvent[]).some(
            (event) => event.type === expected.pallet && event.value.type === expected.name,
        )
    );
}

/**
 * The CASH an inclusion's events say the program sent to People, earmark included, on the pool
 * tier: what the last exchange into CASH returned, which the program sends whole. Null on the
 * other tiers, whose figure is known before the submit: the PSM's batch withdraws the fixed
 * amount it was built with, whatever its mint paid out, and the direct tier exchanges nothing.
 * Null too when the events do not say.
 */
export function sentAmountOf(
    route: ConversionRoute,
    network: ConversionNetwork,
    events: readonly unknown[],
): bigint | null {
    if (route.tier !== "pool") return null;
    const amount = exchangesIntoCash(events, network).at(-1)?.amount_out;
    return typeof amount === "bigint" ? amount : null;
}

/**
 * The step a tick performs or waits in. `await-deposit` waits for the deposit the route expects;
 * `convert` submits the one transaction that converts it and sends the result; `await-arrival`
 * holds until that transfer has credited People in a best block.
 */
export type FundingStep = "await-deposit" | "convert" | "await-arrival" | "done";

/** What a tick reads of the account on the two chains. */
export interface FundingBalances {
    /**
     * The deposit on Asset Hub, in the asset the route expects. Of the native, it is what the
     * account can send.
     */
    deposit: bigint;
    cashOnPeople: bigint;
}

/** What the balances are judged against. */
export interface FundingTargets {
    /** The CASH the account must hold on People. */
    target: bigint;
    /** The deposit the conversion needs right now, its own fees included: the conversion gate. */
    depositNeeded: bigint;
}

/** The next step, from the balances alone. */
export function decideStep(balances: FundingBalances, targets: FundingTargets): FundingStep {
    if (balances.cashOnPeople >= targets.target) return "done";
    if (balances.deposit >= targets.depositNeeded) return "convert";
    return "await-deposit";
}

/**
 * The least an exchange may fill: the target, or the pool's quote for what is converted less the
 * share `shareBps` of it when that is more. The target alone when no share is given, or one that
 * is not between 0 and 9999 basis points.
 */
export function exchangeFloor(
    target: bigint,
    quoted: bigint,
    shareBps: bigint | undefined,
): bigint {
    if (shareBps === undefined || shareBps < 0n || shareBps >= 10_000n) return target;
    const held = (quoted * (10_000n - shareBps)) / 10_000n;
    return held > target ? held : target;
}

/**
 * How a rejection reads when the exchange into CASH filled under its floor: the native pool
 * tier's only exchange, and the asset-fed pool tier's second.
 */
const POOL_EXCHANGE_MISSED = "ExchangeAsset failed with NoDeal";
const ASSET_EXCHANGE_MISSED = "ExchangeAsset #2 failed with NoDeal";
/**
 * How a rejection reads when the chain would not let the native pool tier's program withdraw what
 * it named. The program withdraws once, so the instruction carries no number.
 */
const WITHDRAWAL_REFUSED = "WithdrawAsset failed with FailedToTransactAsset";

/** The least an exchange into CASH may fill, and the rejection that missing it gives. */
interface ExchangeFloor {
    amount: bigint;
    /**
     * The rejection that is retried without counting towards the hold. Set when the slippage share
     * alone put the floor above the target, so missing it is the pool moving under a surplus.
     */
    spared: string | null;
}

/**
 * The floor of a pool tier's exchange into CASH: the target, or the pool's quote less a share of
 * it where a surplus puts that higher, so the surplus converts at the quoted price too. The share
 * is `quoteFloorBps` where the caller gives one and `slippageBps` otherwise.
 */
function exchangeFloorFor(
    input: TickInput,
    target: bigint,
    quoted: bigint,
    missed: string,
): ExchangeFloor {
    const amount = exchangeFloor(target, quoted, input.quoteFloorBps ?? input.slippageBps);
    const raisedBySlippage = input.quoteFloorBps === undefined && amount > target;
    return { amount, spared: raisedBySlippage ? missed : null };
}

/**
 * What one conversion remembers between ticks. Whoever drives the ticks keeps it and hands it
 * back; `tickOnce` changes it in place.
 */
export interface TickState {
    /** Submits so far, rejected ones included. */
    attempts: number;
    /** PSM refusals of the mint so far, at the dry run or at inclusion. */
    psmRefusals: number;
    /** Set while the program is in a block; holds the run in `await-arrival`. Released when that block is replaced. */
    xcmSubmitted: boolean;
    /** The CASH on People before the submit left; the arrival is growth above this. */
    peopleAtXcm: bigint;
    /** When the first tick saw funds, in milliseconds; null while the deposit is awaited. */
    fundsSeenAt: number | null;
    /**
     * The account's nonce at the best block before the last submit, kept until the chain's final
     * word on it: with `xcmSubmitted` unset the answer is owed and a tick settles from the chain
     * what became of the submit; set, the conversion's block going final lets it go.
     */
    nonceAtSubmit: number | null;
    /**
     * The block the program was seen in and its hash, kept until the chain is final past it. A
     * lost answer settled as landed names the best block of the time with no hash. Null once
     * settled.
     */
    inclusionBlock: number | null;
    inclusionHash: string | null;
    /** The target was seen on People in a best block. The run stays done on it while the program's block stands. */
    arrived: boolean;
    /** Paid rejections in a row, with their answer in `lastRejection`. */
    rejections: number;
    lastRejection: string | null;
    /**
     * The CASH the submitted program sends to People, fee earmark included, which is the most a
     * trap of it could hold: what the dry run received, then the exchange's figure at inclusion.
     * Null while nothing has been sent.
     */
    sentToPeople: bigint | null;
    /** What People charged the program in the dry run before the submit: the most it charges a failing one. */
    peopleFeeCash: bigint | null;
}

/** The state of a conversion that has done nothing yet. */
export const freshTickState = (): TickState => ({
    attempts: 0,
    psmRefusals: 0,
    xcmSubmitted: false,
    peopleAtXcm: 0n,
    fundsSeenAt: null,
    nonceAtSubmit: null,
    inclusionBlock: null,
    inclusionHash: null,
    arrived: false,
    rejections: 0,
    lastRejection: null,
    sentToPeople: null,
    peopleFeeCash: null,
});

/**
 * What the tick reads of Asset Hub beyond a sizing's reads and the deposit: the account's nonce,
 * as the runtime call a signer takes its own from gives it, and the chain's height and block
 * hashes.
 */
export interface AssetHubChainReads {
    query: {
        System: {
            Number: { getValue(options?: ReadOptions): Promise<number> };
            BlockHash: { getValue(height: number, options?: ReadOptions): Promise<string> };
        };
    };
    apis: {
        AccountNonceApi: { account_nonce(who: string, options?: ReadOptions): Promise<number> };
    };
}

/** The Asset Hub API a tick runs against. A typed Asset Hub API satisfies it. */
export type TickApi = SizingApi & AssetHubDepositReads & AssetHubChainReads;
/** The People API a tick runs against. A typed People API satisfies it. */
export type TickPeopleApi = PeopleProgramApi & PeopleTrapReads & PeopleBalanceReads;

/**
 * The conversion's progress as its submit shows it. `prepared`: the fees are estimated and both
 * chains passed the dry run, so the conversion goes out next. `converted`: it is in a block,
 * succeeded and carries the tier's conversion event. A submit whose answer was lost reports no
 * `converted`.
 */
export type ConversionFact =
    | { type: "prepared" }
    | { type: "converted"; txHash: string; block: number };

/** What a tick is given. */
export interface TickInput {
    chain: { assetHub: TickApi; individuality: TickPeopleApi };
    /** People's codecs, which a trap's key is computed with. */
    codecs: PeopleCodecs;
    network: ConversionNetwork;
    /** The tier chosen at quote time and saved (`recordedRoute`). Never decided here. */
    route: ConversionRoute;
    /** How the CASH moves to People, as `chooseCashTransfer` answered. */
    transfer: CashTransfer;
    /**
     * The transaction creator of the account that holds the deposit and is credited on People. It
     * signs the conversion, and its public key, an account id of 32 bytes, is the account.
     */
    signer: CommonSignerTxCreator;
    /** The CASH the account must hold on People for the run to be done. */
    target: bigint;
    /** What the conversion is held to, as `sizeFunding` or `quoteDepositValue` gave it. */
    terms: ConversionTerms;
    /**
     * How far below its quote a pool exchange may fill, in basis points from 0 to 9999: the
     * asset-fed pool tier's first exchange, and each pool tier's exchange into CASH where the
     * quote less this share is more than the target. A fill that misses a floor this share raised
     * above the target is retried without counting towards the hold.
     */
    slippageBps: bigint;
    /**
     * The share the exchange into CASH is held to in place of `slippageBps`, in basis points from
     * 0 to 9999. For an account whose target is a token one and bounds no price: a fill that
     * misses this floor counts towards the hold as any other rejection does.
     */
    quoteFloorBps?: bigint;
    /**
     * How many refusals of the mint by the PSM, over the run, hold it. Each is retried a tick
     * later, so with the caller's own pace this is how long a paused pair or a full ceiling is
     * waited out. At least 1. PSM tier only.
     */
    maxPsmRefusals: number;
    /**
     * How many paid rejections in a row with the same answer hold the run. Each costs a dispatch
     * fee. At least 1.
     */
    maxProgramRejections: number;
    /** Bound on each of a tick's chain reads. */
    tickTimeoutMs: number;
    /** Bound on the submit reaching a block; past it the tick fails and a later tick settles from the chain what became of the submit. */
    inclusionTimeoutMs: number;
    /**
     * A claim is registered that takes the CASH off People as it lands. Any growth on People past
     * the balance before the send is then the arrival, whatever its size.
     */
    claimRegistered?: boolean;
    now: () => number;
    /**
     * Whether the conversion may still go out. Asked right before anything of the submit is
     * recorded, so a run stopped during the tick sends nothing and leaves no submit to settle.
     */
    maySubmit?: () => boolean;
    /** The submit's hash and block, reported at inclusion. */
    onTx?: (info: { txHash: string; block: number }) => void;
    /** Runs right before the broadcast, once `state` holds what a tick that never hears the answer needs. */
    onBeforeSubmit?: () => Promise<void> | void;
    onConversion?: (fact: ConversionFact) => void;
}

/** A tick's input with the account its signer signs for. */
type AccountInput = TickInput & {
    /** The account's address, which holds the deposit and is credited on People. */
    address: string;
    /** The account's public key, as the program names it. */
    beneficiaryHex: string;
};

/** The input with the account of `input.signer`, whose public key is the account id. */
function withAccount(input: TickInput): AccountInput {
    const { publicKey } = input.signer;
    if (publicKey.length !== 32) {
        throw new CashConversionInputError(
            `the signer's public key is ${publicKey.length} bytes, not an account id of 32`,
        );
    }
    return { ...input, address: AccountId().dec(publicKey), beneficiaryHex: toHex(publicKey) };
}

/** What a tick did. */
export interface TickOutcome {
    step: FundingStep;
    balances: FundingBalances;
    /** A transaction went out and landed with its dispatch succeeding. */
    submitted: boolean;
    /**
     * The step is `done` and the tick keeps no block that still awaits finality. Until then the
     * chain can discard the block the conversion landed in, and a later tick takes the `done`
     * back: the caller keeps calling until a tick is settled.
     */
    settled: boolean;
}

type BlockTag = "best" | "finalized";

/** A tick's read: bounded, with a failure thrown as the error it is. */
const reader =
    (input: TickInput) =>
    <T>(work: Promise<Result<T, CashConversionError>>, what: string): Promise<T> =>
        bounded(work, input.tickTimeoutMs, what).then(okValue);

const readNonce = (input: AccountInput, at: BlockTag) =>
    bounded(
        input.chain.assetHub.apis.AccountNonceApi.account_nonce(input.address, { at }),
        input.tickTimeoutMs,
        `nonce read (${at})`,
    );

const readBlockNumber = (input: TickInput, at: BlockTag) =>
    bounded(
        input.chain.assetHub.query.System.Number.getValue({ at }),
        input.tickTimeoutMs,
        `block number read (${at})`,
    );

const readDepositAt = (input: AccountInput, at: BlockTag, keepAlive = false) =>
    reader(input)(
        readDeposit(input.chain, routeAsset(input.route, input.network), input.address, {
            at,
            keepAlive,
        }),
        `deposit read (${at})`,
    );

/** The program is in a block. The latch holds until finality settles it, and the rejection count starts over. */
function markLanded(state: TickState, block: number, hash: string | null): void {
    state.xcmSubmitted = true;
    state.inclusionBlock = block;
    state.inclusionHash = hash;
    state.rejections = 0;
    state.lastRejection = null;
}

/**
 * The mortality period a program is submitted with, in blocks. A short one: a submit whose answer
 * was lost can only land while it lasts.
 */
const MORTALITY_PERIOD = 20;

/** What became of a submitted program in the block that included it: it ran, or was rejected. */
type Included = { ok: true } | { ok: false; dispatchError: unknown };

/**
 * Signs and broadcasts the tier's one transaction and resolves with its outcome at inclusion.
 * Before the broadcast, `state` records what a tick that never hears the answer needs; a program
 * that landed keeps it, with the block it was seen in, until finality settles it. A rejection is
 * the caller's to describe. `options` names the asset the dispatch fee is charged in, the native
 * when absent.
 */
async function submitConversion(
    input: AccountInput,
    state: TickState,
    balances: FundingBalances,
    tx: Pick<ProgramTx, "createSubmitAndWatch">,
    options: { asset?: Location } | undefined,
    what: string,
): Promise<Included> {
    const nonce = await readNonce(input, "best");
    // A lost submit found unmoved earlier this tick landed since; the next tick settles it.
    if (state.nonceAtSubmit !== null && nonce !== state.nonceAtSubmit) {
        throw new CashConversionError(
            `${what} not sent: the nonce moved during the tick, an earlier submit landed`,
        );
    }
    if (input.maySubmit?.() === false) {
        throw new CashConversionError(`${what} not sent: the run was stopped during the tick`);
    }
    state.nonceAtSubmit = nonce;
    state.peopleAtXcm = balances.cashOnPeople;
    state.arrived = false;
    // Counted before the broadcast, so a submit whose answer is lost is still counted.
    state.attempts += 1;
    input.onConversion?.({ type: "prepared" });
    await input.onBeforeSubmit?.();
    const submitted = await submitAndWatch(tx, input.signer, {
        timeoutMs: input.inclusionTimeoutMs,
        mortalityPeriod: MORTALITY_PERIOD,
        txOptions: options,
    });
    if (!submitted.ok) {
        const failure = submitted.error;
        // Only a rejection was in a block. Any other failure leaves the submit owed an answer.
        if (!(failure instanceof TxDispatchError)) {
            throw new CashConversionError(`${what} submit: ${failure.message}`, { cause: failure });
        }
        const { txHash, block } = failure;
        if (txHash !== undefined && block !== undefined) {
            input.onTx?.({ txHash, block: block.number });
        }
        state.nonceAtSubmit = null;
        state.sentToPeople = null;
        state.peopleFeeCash = null;
        return { ok: false, dispatchError: failure.dispatchError };
    }
    const included = submitted.value;
    input.onTx?.({ txHash: included.txHash, block: included.block.number });
    if (isConverted(input.route, input.network, included)) {
        input.onConversion?.({
            type: "converted",
            txHash: included.txHash,
            block: included.block.number,
        });
    }
    markLanded(state, included.block.number, included.block.hash);
    // What went out, as the chain reports it on the pool tier; the dry run's figure stands on the
    // others, and where the events do not say.
    state.sentToPeople =
        sentAmountOf(input.route, input.network, included.events) ?? state.sentToPeople;
    return { ok: true };
}

/**
 * A paid rejection: the program was in a block and rolled back, and the dispatch fee is gone. The
 * same answer `maxProgramRejections` times in a row holds the run. Otherwise the tick fails and
 * the next one re-prices and retries.
 */
function rejected(
    input: TickInput,
    state: TickState,
    what: string,
    dispatchError: unknown,
    execArgs: ExecuteArgs,
    floor?: ExchangeFloor,
): never {
    const answer = describeDispatchError(dispatchError, execArgs);
    // The pool moved under a surplus: the next tick takes a fresh quote, and nothing is counted.
    if (answer === floor?.spared)
        throw new CashConversionError(`${what} dispatch rejected: ${answer}`);
    state.rejections = answer === state.lastRejection ? state.rejections + 1 : 1;
    state.lastRejection = answer;
    if (state.rejections >= input.maxProgramRejections) {
        throw new FundingHeldError(`${what}: ${answer}`, "rejected");
    }
    throw new CashConversionError(`${what} dispatch rejected: ${answer}`);
}

/**
 * The last submit's answer was lost, to a process killed mid-send or to the inclusion bound. The
 * chain says whether it landed: People up, or the account emptied, or the nonce moved with the
 * deposit short of what the program needs, and it did. The nonce alone cannot tell, since a
 * program that reaped the account starts its nonce over; the deposit alone cannot either, since a
 * dearer program leaves an intact deposit short. Nothing landed and the nonce unmoved, the same
 * nonce may go out again; the nonce moved with the deposit still convertible, the program failed
 * at dispatch and the tick goes on to re-gate and retry. A paid rejection whose fee left the
 * deposit short of the gate reads as landed too, and the run then waits for an arrival that does
 * not come, until whoever drives the ticks ends it. A program that landed is in the best block or
 * an earlier one, so that is the block finality is then checked against.
 */
async function settleLostSubmit(
    input: AccountInput,
    state: TickState,
    balances: FundingBalances,
    depositNeeded: bigint,
    nonceAtSubmit: number,
): Promise<void> {
    const nonce = await readNonce(input, "best");
    const deposit = await readDepositAt(input, "best");
    const landed =
        balances.cashOnPeople > state.peopleAtXcm ||
        deposit === 0n ||
        (nonce > nonceAtSubmit && deposit < depositNeeded);
    if (!landed) {
        if (nonce > nonceAtSubmit) state.nonceAtSubmit = null;
        return;
    }
    markLanded(state, await readBlockNumber(input, "best"), null);
}

/**
 * A lost answer settled as landed knows no block hash. Once the finalized chain is past that
 * block, the account there shows whether the program ran: its nonce moved, or its deposit gone
 * with the reaped account.
 */
async function convertedAtFinalized(input: AccountInput, nonceAtSubmit: number): Promise<boolean> {
    const [nonce, deposit] = await Promise.all([
        readNonce(input, "finalized"),
        readDepositAt(input, "finalized"),
    ]);
    return nonce > nonceAtSubmit || deposit === 0n;
}

/**
 * The program is in a best block the chain may yet replace, so the finalized chain has the last
 * word once it is past that block: the hash it holds at that height is the block's, the conversion
 * is final and the record of the submit is let go; another hash, the block was replaced, and the
 * latch is released so the tick re-gates and sends again under the same nonce.
 */
async function settleInclusion(
    input: AccountInput,
    state: TickState,
    nonceAtSubmit: number,
    inclusionBlock: number,
    inclusionHash: string | null,
): Promise<void> {
    const finalizedBlock = await readBlockNumber(input, "finalized");
    // Strictly past: a block's hash is recorded by the block after it.
    if (finalizedBlock <= inclusionBlock) return;
    const final =
        inclusionHash === null
            ? await convertedAtFinalized(input, nonceAtSubmit)
            : (await bounded(
                  input.chain.assetHub.query.System.BlockHash.getValue(inclusionBlock, {
                      at: "finalized",
                  }),
                  input.tickTimeoutMs,
                  "block hash read (finalized)",
              )) === inclusionHash;
    if (final) {
        state.nonceAtSubmit = null;
    } else {
        // People drops the arrival with the block.
        state.xcmSubmitted = false;
        state.arrived = false;
    }
    state.inclusionBlock = null;
    state.inclusionHash = null;
}

/**
 * What the gate found: the deposit the conversion needs, what of the deposit asset the target
 * alone takes, and the fees it priced on the way, if it got that far.
 */
type Gate = { depositNeeded: bigint; forTarget: bigint; fees: AssetLegFees | null };

/**
 * The conversion gate: the deposit the conversion needs right now to land `buyNow`. A deposit
 * short of even the bare conversion waits without the fee reads. On the tiers paid in the deposit
 * asset the gate is the figure the deposit was sized at, frozen then: the fees in it are priced
 * through a pool, and re-pricing would raise the bar whenever the native has risen since. The
 * live figure stands in once part of the target has arrived, where the frozen one covers more
 * than is still owed.
 */
async function gateOf(
    input: AccountInput,
    balances: FundingBalances,
    buyNow: bigint,
    owedWhole: boolean,
    earmark: bigint,
): Promise<Gate> {
    const { chain, network, route, terms } = input;
    const read = reader(input);
    if (terms.feesIn === "native") {
        // The plain quote: the deposit was asked with headroom on top, and asking it again here
        // would strand a deposit on any move of the pool.
        const nativeNeeded = await read(
            quoteExactOut(chain, NATIVE, network.cash.location, buyNow),
            "pool quote",
        );
        return {
            depositNeeded: nativeNeeded + terms.keepNativeForFees,
            forTarget: nativeNeeded,
            fees: null,
        };
    }
    const frozen = owedWhole ? terms.quotedDeposit : undefined;
    // At the magnitude the program will carry: everything the account holds.
    const probe = {
        chain,
        network,
        beneficiaryHex: input.beneficiaryHex,
        remoteFeesCash: earmark,
        transfer: input.transfer,
        feePayer: input.signer,
        dryRunFrom: input.address,
    };
    if (route.tier === "direct") {
        if (balances.deposit < buyNow) {
            return { depositNeeded: buyNow, forTarget: buyNow, fees: null };
        }
        const fees = await read(
            estimateDirectProgramFees({ ...probe, depositUnderlying: balances.deposit }),
            "direct program fee estimate",
        );
        return {
            depositNeeded: frozen ?? assetDepositNeeded(buyNow, fees),
            forTarget: buyNow,
            fees,
        };
    }
    if (route.tier === "psm") {
        const floor = sizePsmMint(buyNow, route).externalIn;
        if (balances.deposit < floor) return { depositNeeded: floor, forTarget: floor, fees: null };
        const fees = await read(
            estimatePsmBatchFees({ ...probe, route, depositExternal: balances.deposit }),
            "psm batch fee estimate",
        );
        return {
            depositNeeded: frozen ?? psmDepositNeeded(buyNow, route, fees),
            forTarget: floor,
            fees,
        };
    }
    const asset = assetOf(route);
    const quote = await read(quoteAssetForCash(chain, network, asset, buyNow), "asset pool quote");
    if (balances.deposit < quote.assetIn) {
        return { depositNeeded: quote.assetIn, forTarget: quote.assetIn, fees: null };
    }
    const fees = await read(
        estimateAssetProgramFees({
            ...probe,
            asset,
            depositAsset: balances.deposit,
            minNativeOut: quote.nativeIn,
            minUnderlyingOut: buyNow,
        }),
        "asset program fee estimate",
    );
    return {
        depositNeeded: frozen ?? assetDepositNeeded(quote.assetIn, fees),
        forTarget: quote.assetIn,
        fees,
    };
}

/** The asset an asset-fed pool route is fed with. The tick has checked the terms against the route by now. */
function assetOf(route: ConversionRoute): Location {
    if (!isAssetPoolRoute(route)) {
        throw new CashConversionInputError(
            "the terms are for a tier paid in an asset, and the route names none",
        );
    }
    return route.external;
}

/** What a conversion works from: the tick's input and state, the balances it read, and what it must buy. */
interface Conversion {
    input: AccountInput;
    state: TickState;
    balances: FundingBalances;
    /** The CASH to buy: what People still lacks of the target, and the buffer. */
    buyNow: bigint;
    /** What of the deposit asset `buyNow` alone takes, as the gate priced it. */
    forTarget: bigint;
    earmark: bigint;
}

/**
 * Runs a program on both chains before it is paid for, then submits it. One that would fail, trap
 * assets or land short of what People still lacks is not submitted, and the next tick re-prices.
 * What the dry run received on People is what the program sends, until the inclusion's events say
 * exactly, and what People charged bounds what a trap could be short of. A program rejected at
 * inclusion rolled back whole and left the deposit, less the dispatch fee.
 */
async function dryRunAndSubmit(
    { input, state, balances }: Conversion,
    what: string,
    execArgs: ExecuteArgs,
    options: { asset?: Location } | undefined,
    floor?: ExchangeFloor,
): Promise<void> {
    const { landed, received } = await reader(input)(
        dryRunFundingProgram({
            chain: input.chain,
            network: input.network,
            execArgs,
            from: input.address,
            beneficiaryHex: input.beneficiaryHex,
            mustLand: input.target - balances.cashOnPeople,
        }),
        `${what} dry run`,
    );
    state.sentToPeople = received;
    state.peopleFeeCash = received - landed;
    const tx = input.chain.assetHub.tx.PolkadotXcm.execute(execArgs);
    const included = await submitConversion(input, state, balances, tx, options, what);
    if (!included.ok) rejected(input, state, what, included.dispatchError, execArgs, floor);
}

/** A pool's price for what a deposit converts. None means the pool is missing, which no retry mends until it exists. */
function pricedBy<Quote>(quote: Quote | null): Quote {
    if (quote === null) throw new NoPoolPriceError("no pool prices what the deposit converts");
    return quote;
}

/** A quote under the target would fail the whole program and cost a dispatch fee, so it waits for the next tick instead. */
function clearingTarget(cashOut: bigint, buyNow: bigint): bigint {
    if (cashOut < buyNow) {
        throw new FundingPriceError(
            `pool quote ${cashOut} for the spend is below the target ${buyNow}; waiting for the price`,
        );
    }
    return cashOut;
}

/**
 * The pool tier fed with the native: withdraw all the account can send less the dispatch fee, pay
 * the program's fees in the native, exchange the rest inside the holding and send the result. The
 * exchange's floor is the requirement itself, or a share of the pool's quote where a surplus puts
 * that higher, so the surplus converts at the quoted price and what the pool returns above the
 * floor lands as extra CASH. The program is built with the estimate's dispatch figure, then priced
 * itself and built again if the fee moved, since a floor of another length is a transaction of
 * another length.
 */
async function swapThroughNativePool(conversion: Conversion): Promise<void> {
    const { input, balances, buyNow, earmark } = conversion;
    const { chain, network } = input;
    const read = reader(input);
    const what = "funding program";
    const fees = await read(
        estimateFundingProgramFees({
            chain,
            network,
            beneficiaryHex: input.beneficiaryHex,
            nativeBalance: balances.deposit,
            minUnderlyingOut: buyNow,
            remoteFeesCash: earmark,
            transfer: input.transfer,
            feePayer: input.signer,
            dryRunFrom: input.address,
        }),
        `${what} fee estimate`,
    );
    let floor: ExchangeFloor = { amount: buyNow, spared: null };
    const carve = async (dispatchFee: bigint) => {
        const spend = convertibleOf({
            what,
            deposit: balances.deposit,
            dispatchFee,
            heldBack: fees.payFeesNative,
        });
        const quoted = clearingTarget(
            pricedBy(
                await read(
                    quoteExactIn(chain, NATIVE, network.cash.location, spend),
                    "pool quote (whole balance)",
                ),
            ),
            buyNow,
        );
        floor = exchangeFloorFor(input, buyNow, quoted, POOL_EXCHANGE_MISSED);
        return buildFundingProgram({
            withdrawNative: spend + fees.payFeesNative,
            payFeesNative: fees.payFeesNative,
            minUnderlyingOut: floor.amount,
            remoteFeesCash: earmark,
            beneficiaryHex: input.beneficiaryHex,
            network,
            transfer: input.transfer,
            maxWeight: fees.maxWeight,
        });
    };
    let execArgs = await carve(fees.dispatchNative);
    const dispatchNative = await bounded(
        chain.assetHub.tx.PolkadotXcm.execute(execArgs).getEstimatedFees(input.signer),
        input.tickTimeoutMs,
        `${what} dispatch price`,
    );
    if (dispatchNative !== fees.dispatchNative) execArgs = await carve(dispatchNative);
    // The dispatch fee is paid in the native.
    await dryRunAndSubmit(conversion, what, execArgs, undefined, floor);
}

/**
 * The pool tier fed with an asset: everything the dispatch fee with its margin and what is held
 * back leave, through both pools. The program is built with the gate's dispatch figure, then
 * priced itself and built again if the fee moved: the amounts shift by the difference and keep
 * their length, so once is enough.
 */
async function swapThroughAssetPool(
    conversion: Conversion,
    route: AssetPoolRoute,
    fees: AssetLegFees,
): Promise<void> {
    const { input, balances, buyNow, forTarget, earmark } = conversion;
    const { chain, network } = input;
    const read = reader(input);
    const asset = route.external;
    const what = "asset program";
    let floor: ExchangeFloor = { amount: buyNow, spared: null };
    const carve = async (dispatchFee: bigint) => {
        const spend = convertibleOf({
            what,
            deposit: balances.deposit,
            dispatchFee,
            heldBack: fees.heldBackExternal,
            needed: forTarget,
        });
        const quoted = pricedBy(
            await read(quoteCashForAsset(chain, network, asset, spend), "pool quotes"),
        );
        clearingTarget(quoted.cashOut, buyNow);
        floor = exchangeFloorFor(input, buyNow, quoted.cashOut, ASSET_EXCHANGE_MISSED);
        return buildAssetFundingProgram({
            asset,
            withdrawAsset: spend + fees.feeAllowanceExternal,
            payFeesAsset: fees.feeAllowanceExternal,
            // The first exchange's floor is its quote less the slippage. The second's is the
            // requirement, or its own quote less the share where a surplus puts that higher.
            minNativeOut: (quoted.nativeOut * (10_000n - input.slippageBps)) / 10_000n,
            minUnderlyingOut: floor.amount,
            remoteFeesCash: earmark,
            beneficiaryHex: input.beneficiaryHex,
            network,
            transfer: input.transfer,
            maxWeight: fees.maxWeight,
        });
    };
    let execArgs = await carve(fees.dispatchExternal);
    const priced = await read(
        priceDispatchFee(
            chain,
            chain.assetHub.tx.PolkadotXcm.execute(execArgs),
            input.signer,
            asset,
        ),
        `${what} dispatch price`,
    );
    if (priced.dispatchExternal !== fees.dispatchExternal) {
        execArgs = await carve(priced.dispatchExternal);
    }
    // The dispatch fee is charged in the asset, the one thing the account holds.
    await dryRunAndSubmit(conversion, what, execArgs, { asset }, floor);
}

/**
 * The direct tier: send everything the dispatch fee with its margin and what is held back leave.
 * Nothing is exchanged, so there is no quote to take and no price to wait for.
 */
async function sendDirect(conversion: Conversion, fees: AssetLegFees): Promise<void> {
    const { input, balances, forTarget, earmark } = conversion;
    const { chain, network } = input;
    const cash = network.cash.location;
    const what = "direct program";
    const carve = (dispatchFee: bigint) => {
        const send = convertibleOf({
            what,
            deposit: balances.deposit,
            dispatchFee,
            heldBack: fees.heldBackExternal,
            needed: forTarget,
        });
        return buildDirectFundingProgram({
            withdrawUnderlying: send + fees.feeAllowanceExternal,
            payFeesUnderlying: fees.feeAllowanceExternal,
            remoteFeesCash: earmark,
            beneficiaryHex: input.beneficiaryHex,
            network,
            transfer: input.transfer,
            maxWeight: fees.maxWeight,
        });
    };
    let execArgs = carve(fees.dispatchExternal);
    const priced = await reader(input)(
        priceDispatchFee(
            chain,
            chain.assetHub.tx.PolkadotXcm.execute(execArgs),
            input.signer,
            cash,
        ),
        `${what} dispatch price`,
    );
    if (priced.dispatchExternal !== fees.dispatchExternal) {
        execArgs = carve(priced.dispatchExternal);
    }
    await dryRunAndSubmit(conversion, what, execArgs, { asset: cash });
}

/**
 * The PSM tier: mint everything the dispatch fee with its margin and what is held back leave and
 * send the CASH, in one batch, after the dry run of the whole batch. A refusal by the PSM surfaces
 * at the dry run, with nothing spent, and counts towards the hold; every other failure is the
 * next tick's to retry.
 */
async function mintThroughPsm(
    conversion: Conversion,
    route: PsmRoute,
    fees: AssetLegFees,
): Promise<void> {
    const { input, state, balances, forTarget, earmark } = conversion;
    const { chain, network } = input;
    const what = "psm batch";
    const refused = (dispatchError: unknown) => {
        const kind = psmRefusalKind(dispatchError);
        if (kind === null) return;
        // Nothing to wait for, so hold on the first one.
        if (kind === "will-not-serve") {
            throw new FundingHeldError(describeDispatchError(dispatchError), kind);
        }
        state.psmRefusals += 1;
        if (state.psmRefusals >= input.maxPsmRefusals) {
            throw new FundingHeldError(describeDispatchError(dispatchError), "unavailable");
        }
    };
    const carve = (dispatchFee: bigint): PsmBatch => {
        const externalIn = convertibleOf({
            what,
            deposit: balances.deposit,
            dispatchFee,
            heldBack: fees.heldBackExternal,
            needed: forTarget,
        });
        return buildPsmBatch(chain, {
            route,
            network,
            externalIn,
            cashMinted: psmMintOut(externalIn, route.feeRate),
            feeAllowanceExternal: fees.feeAllowanceExternal,
            remoteFeesCash: earmark,
            beneficiaryHex: input.beneficiaryHex,
            transfer: input.transfer,
            maxWeight: fees.maxWeight,
        });
    };
    let batch = carve(fees.dispatchExternal);
    const priced = await reader(input)(
        priceDispatchFee(chain, batch.batch, input.signer, route.external),
        `${what} dispatch price`,
    );
    if (priced.dispatchExternal !== fees.dispatchExternal) batch = carve(priced.dispatchExternal);
    const landing = await bounded(
        dryRunPsmBatch({
            chain,
            network,
            batch,
            from: input.address,
            beneficiaryHex: input.beneficiaryHex,
            mustLand: input.target - balances.cashOnPeople,
        }),
        input.tickTimeoutMs,
        `${what} dry run`,
    );
    if (!landing.ok) {
        if (landing.error instanceof ProgramRejectedError) refused(landing.error.dispatchError);
        throw landing.error;
    }
    state.sentToPeople = landing.value.received;
    state.peopleFeeCash = landing.value.received - landing.value.landed;
    // The dispatch fee is charged in the external, the one thing the account holds.
    const included = await submitConversion(
        input,
        state,
        balances,
        batch.batch,
        { asset: route.external },
        what,
    );
    // A rejected batch rolls back whole, the mint included.
    if (!included.ok) {
        if (psmRefusalKind(included.dispatchError) === null) {
            rejected(input, state, what, included.dispatchError, batch.execArgs);
        }
        // A refusal by the PSM counts as one, and not as a rejection of the program as well: the
        // two limits are the caller's, and each has its own meaning.
        refused(included.dispatchError);
        const answer = describeDispatchError(included.dispatchError, batch.execArgs);
        throw new CashConversionError(`${what} dispatch rejected: ${answer}`);
    }
}

/** The fees the gate priced this very tick, which a deposit past the bare conversion always did. */
function pricedFees(gate: Gate, tier: string): AssetLegFees {
    if (gate.fees === null) {
        throw new CashConversionError(`${tier} tier: the convert step has no fee estimate`);
    }
    return gate.fees;
}

async function tick(input: AccountInput, state: TickState): Promise<TickOutcome> {
    const { network, route, terms } = input;
    const read = reader(input);
    const cashOnPeopleAt = (at: BlockTag) =>
        read(
            peopleAssetBalance(input.chain, network.cash.locationOnPeople, input.address, { at }),
            `People read (${at})`,
        );
    for (const [name, share] of [
        ["slippageBps", input.slippageBps],
        ["quoteFloorBps", input.quoteFloorBps],
    ] as const) {
        if (share !== undefined && (share < 0n || share >= 10_000n)) {
            throw new CashConversionInputError(
                `${name} of ${share} basis points is not between 0 and 9999`,
            );
        }
    }
    for (const [name, count] of [
        ["maxPsmRefusals", input.maxPsmRefusals],
        ["maxProgramRejections", input.maxProgramRejections],
    ] as const) {
        if (!Number.isInteger(count) || count < 1) {
            throw new CashConversionInputError(`${name} of ${count} is not a count of at least 1`);
        }
    }
    const paidInNative = route.tier === "pool" && !isAssetPoolRoute(route);
    if ((terms.feesIn === "native") !== paidInNative) {
        throw new CashConversionInputError(
            `terms with fees in the ${terms.feesIn} are not this route's`,
        );
    }
    const buyAmount = input.target + terms.remoteFeeBuffer;
    const [deposit, peopleHeld] = await Promise.all([
        // What keeps an account open can land after this read and be gone by the next, so a
        // refused withdrawal holds the existential deposit back whatever the account shows.
        readDepositAt(input, "finalized", state.lastRejection === WITHDRAWAL_REFUSED),
        cashOnPeopleAt("best"),
    ]);

    if (state.xcmSubmitted && state.nonceAtSubmit !== null && state.inclusionBlock !== null) {
        await settleInclusion(
            input,
            state,
            state.nonceAtSubmit,
            state.inclusionBlock,
            state.inclusionHash,
        );
    }

    const balances: FundingBalances = { deposit, cashOnPeople: peopleHeld };

    // Nothing has arrived: the program may have left the CASH in People's trap. After the
    // inclusion is settled, so a program whose block was discarded is sent again, not scanned for.
    if (
        state.xcmSubmitted &&
        !state.arrived &&
        state.sentToPeople !== null &&
        peopleHeld <= state.peopleAtXcm
    ) {
        const trap = await read(
            findTrap({
                chain: input.chain,
                codecs: input.codecs,
                network,
                claimerHex: input.beneficiaryHex,
                sent: state.sentToPeople,
                span: trapScanSpan(state.peopleFeeCash),
                // What the program's dry run had to land before it was submitted.
                mustLand: input.target - state.peopleAtXcm,
            }),
            "trap read",
        );
        if (trap !== null) {
            throw new FundingTrappedError(trap.amount, trap.key, input.beneficiaryHex);
        }
    }

    const arrivedShort = (held: bigint) => held > state.peopleAtXcm && held < input.target;
    // Once the target arrived, or a claim is registered, what People holds is what the claim left
    // there, never a shortfall.
    if (
        state.xcmSubmitted &&
        !state.arrived &&
        !input.claimRegistered &&
        arrivedShort(peopleHeld)
    ) {
        // The verdict ends the run, so People's finalized block gives it.
        const finalized = await cashOnPeopleAt("finalized");
        if (arrivedShort(finalized)) throw new FundingShortfallError(finalized, input.target);
    }

    // Only the convert-or-wait decision needs the pool's price or the program's fees.
    const needsGate = !state.xcmSubmitted && peopleHeld < input.target;
    // Net of what People already holds, so a run resumed after a partial arrival does not ask for
    // the whole deposit a second time.
    const buyNow = buyAmount > peopleHeld ? buyAmount - peopleHeld : 0n;
    const earmark = destinationEarmark(buyNow, terms.remoteFeeBuffer);
    const gate: Gate = needsGate
        ? await gateOf(input, balances, buyNow, buyNow === buyAmount, earmark)
        : { depositNeeded: 0n, forTarget: 0n, fees: null };

    if (!state.xcmSubmitted && state.nonceAtSubmit !== null) {
        await settleLostSubmit(input, state, balances, gate.depositNeeded, state.nonceAtSubmit);
    }
    const step = decideStep(balances, { target: input.target, depositNeeded: gate.depositNeeded });
    // Hold in await-arrival while the submitted transfer has not yet credited People. A stale read
    // right after the submit still shows the deposit, and without this latch it would be converted
    // twice.
    let effective: FundingStep = state.xcmSubmitted && step !== "done" ? "await-arrival" : step;
    if (input.claimRegistered && state.xcmSubmitted && peopleHeld > state.peopleAtXcm) {
        effective = "done";
    }
    // Once the arrival was seen the run stays done while the program's block stands.
    if (effective === "done") {
        state.arrived = true;
    } else if (state.arrived && state.xcmSubmitted) {
        effective = "done";
    }
    // Funds seen: from here the conversion is on the clock.
    if (state.fundsSeenAt === null && effective !== "await-deposit") {
        state.fundsSeenAt = input.now();
    }
    if (effective !== "convert") {
        const settled = effective === "done" && state.inclusionBlock === null;
        return { step: effective, balances, submitted: false, settled };
    }

    const conversion: Conversion = {
        input,
        state,
        balances,
        buyNow,
        forTarget: gate.forTarget,
        earmark,
    };
    if (route.tier === "direct") {
        await sendDirect(conversion, pricedFees(gate, "direct"));
    } else if (route.tier === "psm") {
        await mintThroughPsm(conversion, route, pricedFees(gate, "psm"));
    } else if (isAssetPoolRoute(route)) {
        await swapThroughAssetPool(conversion, route, pricedFees(gate, "asset pool"));
    } else {
        await swapThroughNativePool(conversion);
    }
    return { step: effective, balances, submitted: true, settled: false };
}

/**
 * One reading of the balances and at most one action on them. A failure is retried by calling
 * again, except the three that end a run, `FundingShortfallError`, `FundingTrappedError` and
 * `FundingHeldError`, and a `CashConversionInputError`, which the same input meets again and which is
 * returned before anything is read. A `NoPoolPriceError` is retried like any other: a pool gave no
 * price, and no read failed. A tick that fails has changed `state` too, the record of a submit
 * owed an answer among it, so the caller keeps `state` whatever the tick returns. A returned
 * `done` holds while the program's block stands, and a later tick takes it back when the chain
 * discards the block: the caller keeps calling after a `done` until a tick is `settled`.
 */
export function tickOnce(
    input: TickInput,
    state: TickState,
): Promise<Result<TickOutcome, CashConversionError>> {
    return attempt(() => tick(withAccount(input), state));
}
