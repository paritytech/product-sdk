// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The saved-state envelope: what a provider's session keeps in the worker's
 * own host storage, under {@link sessionStateKey}, and reads back when the
 * core hands the session over again after a restart.
 *
 * The envelope is UTF-8 JSON, `{ f, v, s, j, c? }`:
 * - `f`, the envelope's own format, so it can change without touching providers;
 * - `v`, the provider's state version from its {@link SavedStateSpec};
 * - `s`, the provider's state;
 * - `j`, the journal of top-ups, payment requests and actions the session
 *   started, which the library keeps so a restart finds them again;
 * - `c`, the cancel offer the session made and whether the user accepted it,
 *   when there is one.
 *
 * Bigints are kept as `{ "$big": "<decimal>" }`, so providers store them as they are.
 *
 * @module
 */
import type { FundingAssignment, HexString } from "@parity/truapi";

import { fromHex, toHex } from "../truapi.js";

/** The envelope format this build writes and reads. */
const ENVELOPE_FORMAT = 1;

/** Prefix of the storage keys sessions keep their state under. */
const STATE_KEY_PREFIX = "product-sdk:funding-provider:session:";

/**
 * The key in the worker's host storage that session `intent` keeps its state
 * under. A provider's own keys must not start with
 * `product-sdk:funding-provider:`.
 */
export function sessionStateKey(intent: string): string {
    return STATE_KEY_PREFIX + intent;
}

/** How a provider's saved state is versioned, created and migrated. */
export interface SavedStateSpec<S> {
    /** The provider's own format number. Bump it on an incompatible change. */
    version: number;
    /** State for a session that saved nothing this provider can read. */
    initial(assignment: FundingAssignment): S;
    /**
     * Read the state an earlier `version` saved, or return `undefined` to
     * start the session over from {@link initial}.
     */
    migrate?(state: unknown, fromVersion: number): S | undefined;
}

/** One top-up, payment request or action the session started, by step. */
export interface JournalEntry {
    /** `paymentSeen`: money moved on the provider's own rail. */
    kind: "topUp" | "request" | "action" | "paymentSeen";
    /** The id it was started under. */
    id: HexString;
    /** The amount of a top-up or payment request. */
    amount?: bigint;
    /** Unix ms when it was first started. */
    at: number;
    /** Whether an action finished. */
    done?: boolean;
    /** What a finished action returned. */
    result?: unknown;
}

/** The library's journal: what the session started, by step. */
export type Journal = Record<string, JournalEntry>;

/** A cancel offer the session made, open or accepted. Amounts in balance units. */
export interface SavedCancel {
    state: "offered" | "accepted";
    fee: bigint;
    refund: bigint;
    /** Unix ms the offer lapses at, if it does. */
    expiresAt?: number;
}

/** What a session reads back from storage. */
export interface RestoredState<S> {
    state: S;
    journal: Journal;
    cancel?: SavedCancel;
    /** Whether storage held state this provider could read. */
    resumed: boolean;
}

interface Envelope {
    f: number;
    v: number;
    s: unknown;
    j: Journal;
    c?: SavedCancel;
}

function isSavedCancel(value: unknown): value is SavedCancel {
    if (value === null || typeof value !== "object") return false;
    const cancel = value as Partial<SavedCancel>;
    return (
        (cancel.state === "offered" || cancel.state === "accepted") &&
        typeof cancel.fee === "bigint" &&
        typeof cancel.refund === "bigint" &&
        (cancel.expiresAt === undefined || typeof cancel.expiresAt === "number")
    );
}

function replacer(_key: string, value: unknown): unknown {
    return typeof value === "bigint" ? { $big: value.toString() } : value;
}

function reviver(_key: string, value: unknown): unknown {
    if (
        value !== null &&
        typeof value === "object" &&
        Object.keys(value).length === 1 &&
        typeof (value as { $big?: unknown }).$big === "string"
    ) {
        return BigInt((value as { $big: string }).$big);
    }
    return value;
}

/** JSON with bigints, as hex bytes, for the host's storage and the screen channel. */
export function encodeJson(value: unknown): HexString {
    return toHex(new TextEncoder().encode(JSON.stringify(value, replacer)));
}

/** The inverse of {@link encodeJson}. Throws on bytes that are not such JSON. */
export function decodeJson(hex: HexString): unknown {
    return JSON.parse(new TextDecoder().decode(fromHex(hex)), reviver);
}

/** Encode the state, journal and cancel offer into the bytes kept in storage. */
export function encodeEnvelope<S>(
    spec: SavedStateSpec<S>,
    state: S,
    journal: Journal,
    cancel?: SavedCancel,
): HexString {
    const envelope: Envelope = { f: ENVELOPE_FORMAT, v: spec.version, s: state, j: journal };
    if (cancel !== undefined) envelope.c = cancel;
    return encodeJson(envelope);
}

/**
 * Read the state and journal `saved` holds for `assignment`. Anything this
 * build cannot read starts the session over from `spec.initial`, without
 * losing the journal when only the provider's state is unreadable: the
 * journal is what keeps a restarted session from moving funds twice.
 */
export function decodeEnvelope<S>(
    saved: HexString | undefined,
    assignment: FundingAssignment,
    spec: SavedStateSpec<S>,
): RestoredState<S> {
    const fresh = (journal: Journal = {}, cancel?: SavedCancel): RestoredState<S> => ({
        state: spec.initial(assignment),
        journal,
        ...(cancel === undefined ? {} : { cancel }),
        resumed: false,
    });
    if (saved === undefined) return fresh();
    let envelope: Envelope;
    try {
        envelope = decodeJson(saved) as Envelope;
    } catch {
        return fresh();
    }
    if (envelope === null || typeof envelope !== "object" || envelope.f !== ENVELOPE_FORMAT) {
        return fresh();
    }
    const journal = envelope.j && typeof envelope.j === "object" ? envelope.j : {};
    const cancel = isSavedCancel(envelope.c) ? envelope.c : undefined;
    const kept = cancel === undefined ? { journal } : { journal, cancel };
    if (envelope.v === spec.version) {
        return { state: envelope.s as S, ...kept, resumed: true };
    }
    const migrated = spec.migrate?.(envelope.s, envelope.v);
    return migrated === undefined
        ? fresh(journal, cancel)
        : { state: migrated, ...kept, resumed: true };
}

if (import.meta.vitest) {
    const { test, expect, describe } = import.meta.vitest;

    interface V2 {
        phase: string;
        order?: string;
        amount: bigint;
    }
    const spec: SavedStateSpec<V2> = {
        version: 2,
        initial: () => ({ phase: "new", amount: 0n }),
        migrate: (state, from) =>
            from === 1 ? { ...(state as { phase: string }), amount: 0n } : undefined,
    };
    const assignment: FundingAssignment = { intent: "i", direction: "In" };

    describe("saved-state envelope", () => {
        test("round-trips state, journal and bigints", () => {
            const journal: Journal = {
                "topup/0": { kind: "topUp", id: "0x01", amount: 5n, at: 1 },
            };
            const saved = encodeEnvelope(spec, { phase: "paid", amount: 10n }, journal);
            expect(decodeEnvelope(saved, assignment, spec)).toEqual({
                state: { phase: "paid", amount: 10n },
                journal,
                resumed: true,
            });
        });

        test("nothing saved starts from initial", () => {
            expect(decodeEnvelope(undefined, assignment, spec)).toEqual({
                state: { phase: "new", amount: 0n },
                journal: {},
                resumed: false,
            });
        });

        test("an earlier version is migrated", () => {
            const v1 = encodeEnvelope({ version: 1, initial: () => ({}) }, { phase: "paid" }, {});
            const restored = decodeEnvelope(v1, assignment, spec);
            expect(restored.state).toEqual({ phase: "paid", amount: 0n });
            expect(restored.resumed).toBe(true);
        });

        test("a version migrate refuses starts over but keeps the journal", () => {
            const journal: Journal = {
                payment: { kind: "request", id: "0x02", amount: 1n, at: 1 },
            };
            const v9 = encodeEnvelope({ version: 9, initial: () => ({}) }, { x: 1 }, journal);
            expect(decodeEnvelope(v9, assignment, spec)).toEqual({
                state: { phase: "new", amount: 0n },
                journal,
                resumed: false,
            });
        });

        // A restart must know an offer is open, or accepted, before the
        // provider's flow passes the point the cancel would undo.
        test("a cancel offer comes back with the state, and with a fresh one", () => {
            const cancel: SavedCancel = {
                state: "accepted",
                fee: 1n,
                refund: 9n,
                expiresAt: 1_000,
            };
            const saved = encodeEnvelope(spec, { phase: "paid", amount: 10n }, {}, cancel);
            expect(decodeEnvelope(saved, assignment, spec).cancel).toEqual(cancel);
            const v9 = encodeEnvelope({ version: 9, initial: () => ({}) }, {}, {}, cancel);
            expect(decodeEnvelope(v9, assignment, spec).cancel).toEqual(cancel);
            const malformed = encodeJson({ f: 1, v: 2, s: {}, j: {}, c: { state: "maybe" } });
            expect(decodeEnvelope(malformed, assignment, spec).cancel).toBeUndefined();
        });

        test("bytes that are not an envelope start over", () => {
            expect(decodeEnvelope("0xdeadbeef", assignment, spec).resumed).toBe(false);
            expect(decodeEnvelope(encodeJson({ f: 7 }), assignment, spec).resumed).toBe(false);
        });

        test("each session keeps its state under its own key", () => {
            expect(sessionStateKey("a")).not.toBe(sessionStateKey("b"));
            expect(sessionStateKey("a").startsWith("product-sdk:funding-provider:")).toBe(true);
        });
    });
}
