// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import type { Result } from "@parity/result";
import type { SignerManager } from "@parity/product-sdk-signer";
import type {
    BatchableCall,
    SubmitOptions,
    TxError,
    TxResult,
    Weight,
} from "@parity/product-sdk-tx";
import type { HexString, SS58String } from "polkadot-api";

import type { ContractError } from "./errors.js";
import type { ContractDryRunAt } from "./runtime.js";

// Re-export from the tx package — single source of truth.
export type { TxResult, SubmitOptions, BatchableCall } from "@parity/product-sdk-tx";

// ---------------------------------------------------------------------------
// cdm.json schema
// ---------------------------------------------------------------------------

export type CdmJsonDependencyVersion = number | string;

/**
 * A deployed contract's on-chain address, ABI, and optional metadata CID.
 *
 * `metadataCid` is optional because real-world cdm.json files (e.g.
 * `paritytech/playground-cli/cdm.json`) don't always include it — only
 * `version`, `address`, and `abi` are load-bearing for `getContract()`.
 */
export interface CdmJsonContract {
    version: number;
    address: HexString;
    abi: AbiEntry[];
    metadataCid?: string;
}

/** A project's `cdm.json` manifest. */
export interface CdmJson {
    dependencies: Record<string, CdmJsonDependencyVersion>;
    contracts?: Record<string, CdmJsonContract>;
    registry?: HexString;
}

// ---------------------------------------------------------------------------
// ABI types (Solidity-compatible — emitted by cargo-pvm-contract and any
// Solidity toolchain targeting pallet-revive)
// ---------------------------------------------------------------------------

/** An ABI parameter or return value, with support for nested tuple and struct types. */
export interface AbiParam {
    name: string;
    type: string;
    components?: AbiParam[];
}

/** One function, constructor, or event in a contract's ABI. */
export interface AbiEntry {
    type: string;
    name?: string;
    inputs: AbiParam[];
    outputs?: AbiParam[];
    stateMutability?: string;
}

// ---------------------------------------------------------------------------
// Contract type system
// ---------------------------------------------------------------------------

/** Per-contract definition shape — generated into `.cdm/contracts.d.ts` via module augmentation. */
export interface ContractDef {
    methods: Record<string, { args: any[]; response: any }>;
}

/**
 * Augmentable interface extended by codegen with per-contract method types.
 *
 * After running `cdm install`, a generated `.d.ts` file augments this
 * interface so that `ContractManager.getContract()` returns fully-typed
 * contract handles.
 */
// biome-ignore lint/suspicious/noEmptyInterface: extended by codegen
export interface Contracts {}

/**
 * Result from a read-only contract query.
 *
 * On success, `value` is the decoded response and `gasRequired` is the
 * `Weight` consumed by `ReviveApi.call`'s dry-run — consumable directly by
 * `Revive.call`'s `weight_limit` parameter.
 *
 * On failure, `value` carries the raw dispatch-error payload the runtime
 * returned (typically a tagged enum like `{ type: "Module", value: ... }`,
 * `{ type: "ContractReverted" }`, or `{ type: "AccountNotMapped" }` — see the
 * `Revive` pallet error variants). Surfacing it lets callers narrow on shape
 * to diagnose silent failures instead of seeing `undefined` and being unable
 * to tell whether the contract reverted, gas estimation failed, or the
 * dry-run never ran. `gasRequired` is still populated when the runtime
 * reported a weight even though the call ultimately failed (e.g. a revert
 * after partial execution); it's optional because some failure modes don't
 * carry one.
 */
export type QueryResult<T> =
    | { success: true; value: T; gasRequired: Weight }
    | { success: false; value: unknown; gasRequired?: Weight };

/** Options for query calls — passed as the last argument after positional args. */
export interface QueryOptions {
    origin?: SS58String;
    value?: bigint;
    /**
     * Override the block targeted by this dry-run. Accepts `"best"`,
     * `"finalized"`, or a block hash. Defaults to the runtime's configured
     * `at` (see `createContractRuntimeFromClient({ at })`), which is `"best"`
     * unless overridden — chosen so `.query()` observes the same state as
     * `.tx()` resolved at best-block.
     */
    at?: ContractDryRunAt;
}

/**
 * Options for transaction calls — passed as the last argument after positional args. They take
 * the submission's options except `txOptions`, which a contract call does not hand on.
 */
export interface TxOptions extends Omit<SubmitOptions, "txOptions"> {
    signer?: CommonSignerTxCreator;
    origin?: SS58String;
    value?: bigint;
    gasLimit?: Weight;
    storageDepositLimit?: bigint;
    /**
     * Override the block targeted by the sizing dry-run that `.tx()` runs
     * before submission. Accepts `"best"`, `"finalized"`, or a block hash.
     * Defaults to the runtime's configured `at` (see
     * `createContractRuntimeFromClient({ at })`), which is `"best"` unless
     * overridden. No-op when both `gasLimit` and `storageDepositLimit` are
     * passed — the dry-run is skipped entirely in that case.
     */
    at?: ContractDryRunAt;
}

/**
 * Options for `.prepare()` — subset of {@link TxOptions}.
 *
 * Signer and submission lifecycle options (`signer`, `waitFor`, `timeoutMs`,
 * `mortalityPeriod`, `onStatus`) are intentionally absent — those belong to
 * the batch submission, not the individual prepared call.
 */
export interface PrepareOptions {
    origin?: SS58String;
    value?: bigint;
    gasLimit?: Weight;
    storageDepositLimit?: bigint;
    /**
     * Override the block targeted by the sizing dry-run. See
     * {@link TxOptions.at}.
     */
    at?: ContractDryRunAt;
}

/** Mutable defaults shared across all contract handles from a manager. */
export interface ContractDefaults {
    origin?: SS58String;
    signer?: CommonSignerTxCreator;
    signerManager?: SignerManager;
}

/**
 * Options for {@link createContract} and base for {@link ContractManagerOptions}.
 *
 * Signer resolution order (highest wins):
 * 1. Explicit override in call options
 * 2. `signerManager` (current logged-in account)
 * 3. Static `defaultSigner` / `defaultOrigin`
 */
export interface ContractOptions {
    /**
     * Signer manager from `@parity/product-sdk-signer`. When provided, the
     * currently selected account is used as the default signer and origin
     * for all contract interactions. Resolved at call time so account
     * switches are reflected immediately.
     */
    signerManager?: SignerManager;
    /** Static fallback caller address for queries. */
    defaultOrigin?: SS58String;
    /** Static fallback signer for transactions. */
    defaultSigner?: CommonSignerTxCreator;
}

/** Options for {@link ContractManager} construction. */
export type ContractManagerOptions = ContractOptions;

/** Options for resolving installed CDM contract addresses from the live CDM registry. */
export interface LiveContractResolutionOptions {
    /** CDM registry contract address. Defaults to `cdm.json.registry`. */
    registryAddress?: HexString;
    /** Subset of installed libraries to resolve. Defaults to every contract in the manifest. */
    libraries?: readonly string[];
    /** Origin used for CDM registry dry-run queries. Defaults to `defaultOrigin` in manager helpers. */
    registryOrigin?: SS58String;
}

/**
 * A typed contract handle where each ABI method exposes `.query()` and `.tx()`.
 *
 * Both accept the method's positional arguments followed by an optional
 * options object as the last argument.
 */
export type Contract<C extends ContractDef> = {
    [K in keyof C["methods"]]: {
        /**
         * Dry-run the method (read-only). Does not submit a transaction or
         * cost gas. Returns the decoded response and estimated gas required.
         *
         * Origin is resolved from: explicit `{ origin }` option → signerManager →
         * defaultOrigin → pallet-revive account fallback.
         */
        query: (
            ...args: [...C["methods"][K]["args"], opts?: QueryOptions]
        ) => Promise<QueryResult<C["methods"][K]["response"]>>;
        /**
         * Sign, submit, and watch the method as an on-chain transaction.
         * Resolves at best-block by default (configurable via `waitFor`).
         *
         * Signer is resolved from: explicit `{ signer }` option → signerManager →
         * defaultSigner.
         *
         * @returns A {@link Result}: `ok(TxResult)` once included/finalized, or `err`
         *   carrying a `ContractError` (no signer available, pre-submit dry-run failed,
         *   or the call reverted) or a `TxError` (submission/dispatch failure).
         */
        tx: (
            ...args: [...C["methods"][K]["args"], opts?: TxOptions]
        ) => Promise<Result<TxResult, ContractError | TxError>>;
        /**
         * Prepare the method as a {@link BatchableCall} — returns the same
         * submittable that `.tx()` would build, but without signing or
         * submitting. Consumable directly by `batchSubmitAndWatch` from
         * `@parity/product-sdk-tx`:
         *
         * ```ts
         * import { batchSubmitAndWatch } from "@parity/product-sdk-tx";
         *
         * const a = contract.transfer.prepare(addr1, 100n);
         * const b = contract.transfer.prepare(addr2, 200n);
         * await batchSubmitAndWatch([a, b], api, signer);
         * ```
         *
         * Sizing: when either `gasLimit` or `storageDepositLimit` is
         * omitted, `.prepare()` runs a `ReviveApi.call` dry-run (same as
         * `.tx()`) against the fallback origin to fill the missing
         * field(s) — pass both to skip the dry-run entirely. A failing
         * dry-run yields `err({@link ContractDryRunFailedError})` before the
         * call is constructed.
         *
         * `.prepare()` does not require a signer; the batch's signer
         * replaces the dispatched origin at submission.
         *
         * @returns A {@link Result}: `ok(BatchableCall)`, or `err(ContractError)` if the
         *   pre-build dry-run fails or the call reverts.
         */
        prepare: (
            ...args: [...C["methods"][K]["args"], opts?: PrepareOptions]
        ) => Promise<Result<BatchableCall, ContractError>>;
    };
};
