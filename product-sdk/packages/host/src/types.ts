// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Public types for the host wrappers.
 *
 * The statement-store types are re-exported from `@parity/truapi` so the Parity
 * surface stays in lockstep with the in-house protocol codec types. Their fields
 * are `0x`-prefixed hex strings (`HexString`) and their enums are `{ tag }` unions.
 */

import type {
    HexString,
    ProductAccountId,
    RemoteStatementStoreSubscribeItem,
    SignedStatement,
    Statement,
    StatementProof,
} from "@parity/truapi";

// Statement-store types, re-exported verbatim from `@parity/truapi` (imported
// above for the local signatures): `Statement` / `SignedStatement` /
// `StatementProof` / `ProductAccountId`. Their fields are
// `0x`-prefixed `HexString`s and their enums are `{ tag }` unions; the proof
// variants cover `Sr25519` / `Ed25519` / `Ecdsa` / `OnChain`.
export type { ProductAccountId, SignedStatement, Statement, StatementProof };

// A statement topic is a 32-byte tag. truapi 0.23 dropped the `Topic` alias for
// the inline `HexString`; kept here so this package's public surface is unchanged.
export type Topic = HexString;

/**
 * Persistent storage exposed by the host container, including string, JSON
 * and raw byte (`readBytes`/`writeBytes`) accessors. Most apps reach it
 * indirectly through the Storage package's `KvStore`; reach for it directly
 * via {@link getHostLocalStorage} when you need raw host storage without the
 * KV abstraction.
 *
 * Backed by `truApi.localStorage.*` (raw `read`/`write`/`clear` over hex bytes);
 * {@link getHostLocalStorage} adapts that into this richer surface. `readString`
 * resolves to `""` for a missing key and `readJSON`/`readBytes` to
 * `null`/`undefined`.
 *
 * The host keeps separate values for each wallet and for the signed-out state,
 * so a sign-in, sign-out or wallet switch changes what a key reads.
 */
export interface HostLocalStorage {
    /** Read a UTF-8 string value; `""` when the key is absent. */
    readString(key: string): Promise<string>;
    /** Write a UTF-8 string value. */
    writeString(key: string, value: string): Promise<void>;
    /** Read and JSON-parse a value; `null` when the key is absent. */
    readJSON(key: string): Promise<unknown>;
    /** JSON-stringify and write a value. */
    writeJSON(key: string, value: unknown): Promise<void>;
    /** Read raw bytes; `undefined` when the key is absent. */
    readBytes(key: string): Promise<Uint8Array | undefined>;
    /** Write raw bytes. */
    writeBytes(key: string, value: Uint8Array): Promise<void>;
    /** Remove a key. */
    clear(key: string): Promise<void>;
    /**
     * Call `onValue` with the key's raw bytes, `undefined` when it is absent, then
     * again after each change. On a host that keeps storage per wallet
     * (truapi 0.35 and later), a sign-in, sign-out or wallet switch counts as one.
     * Absent on a storage that cannot tell.
     */
    subscribe?(key: string, onValue: (value: Uint8Array | undefined) => void): HostSubscription;
}

/**
 * Topic-based subscription filter. The host delivers statements that match
 * either *all* of the listed topics (`matchAll`) or *any* of them (`matchAny`).
 *
 * This is a field-discriminated form of truapi's `RemoteStatementStoreSubscribeRequest`,
 * which is a tagged union (`{ tag: "MatchAll"; value: Topic[] } | { tag: "MatchAny"; value: Topic[] }`).
 * The transport maps between the two.
 */
export type StatementTopicFilter = { matchAll: Topic[] } | { matchAny: Topic[] };

/**
 * A page of signed statements delivered by {@link HostStatementStore.subscribe}.
 *
 * truapi's `RemoteStatementStoreSubscribeItem`, re-exported under a friendlier
 * name. Pages arrive sequentially; `isComplete` is `false` while the host
 * streams the historical backfill and `true` once it's done (and on every
 * subsequent live-update page).
 */
export type StatementsPage = RemoteStatementStoreSubscribeItem;

/**
 * Subscription handle returned by the host. Exposes `unsubscribe()` plus an
 * `onInterrupt` hook that fires if the host interrupts the subscription
 * server-side; `onInterrupt` returns a function that cancels the hook.
 */
export interface HostSubscription {
    unsubscribe(): void;
    onInterrupt(callback: (reason?: unknown) => void): () => void;
}

/**
 * Statement Store handle exposed by the host container, backed by
 * `truApi.statementStore.*`. `subscribe` streams matching statements;
 * `createProofAuthorized` signs a statement with the product's RFC-10 allowance
 * account (the sponsored path — no per-call account id); `submit` publishes a
 * signed statement. The `statement-store` package layers a higher-level client
 * on top.
 */
export interface HostStatementStore {
    subscribe(
        filter: StatementTopicFilter,
        callback: (page: StatementsPage) => void,
    ): HostSubscription;
    createProofAuthorized(statement: Statement): Promise<StatementProof>;
    submit(signedStatement: SignedStatement): Promise<void>;
}
