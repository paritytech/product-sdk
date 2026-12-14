// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { CompatibilityLevel } from "polkadot-api";
import { ReputationDecodeError, ReputationError, ReputationUnavailableError } from "./errors.js";
import type { HonourCounts } from "./honour-counts.js";
import type { HonourSnapshot, HonourTally, SubjectId } from "./honour.js";

/**
 * pallet-honour's storage version: a little-endian u16 under
 * `twox128("Honour") ++ twox128(":__STORAGE_VERSION__:")`. A missing value is 0.
 */
export const HONOUR_STORAGE_VERSION_KEY =
    "0x316d8a98c655205accc0e15aa7a665574e7b9012096b41c4eb3aaf947f6ea429";

/**
 * The storage version from which `Honour.Counts` holds every vote. The pallet's
 * multi-block migration `v2::CountActivePoints` counts the votes point by
 * point, removes each subject's `Tally` entry as it reaches the subject, and
 * sets this version after the last point. A fresh chain starts at it.
 *
 * The reads trust `Counts` at this version and above, so they assume a later
 * pallet-honour migration that rebuilds `Counts` raises the version only once
 * it is done, as this one does.
 */
export const COUNTED_STORAGE_VERSION = 2;

const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;
const U32_MAX = 4_294_967_295;
/** The score of a subject without votes: -1 offsets the voter's own vote. */
const DEFAULT_SCORE = -1;
const U16_LE = /^0x[0-9a-fA-F]{4}$/;

type At = { at: string; signal?: AbortSignal };

/** What polkadot-api's compatibility helpers say about one entry. */
interface EntryCompat {
    isCompatible(from?: CompatibilityLevel): boolean;
}

/** The parts of an untyped api's static apis that {@link readHonourStorage} reads. */
type UntypedStatics = {
    compat?: { query?: Record<string, Record<string, EntryCompat | undefined> | undefined> };
};

/** The untyped api of a People chain client. */
export interface UntypedHonourApi {
    // polkadot-api types an untyped api's `compat` and `query` loosely
    // (`unknown`, mapped types over `any`), so a real client fits only if these
    // are `unknown` too. `readHonourStorage` narrows them.
    getStaticApis(options: At): Promise<{ compat: unknown }>;
    query: unknown;
}

/**
 * The raw People chain client the Honour reads use; a polkadot-api
 * `PolkadotClient` fits. Honour is read untyped because generated descriptors
 * follow the live runtimes: they may still list `Honour.Tally`, which a
 * runtime that counts votes no longer keeps, or predate `Honour.Counts`. The
 * runtime's metadata at the read's block decides what is read.
 */
export interface UntypedHonourClient {
    getFinalizedBlock(): Promise<{ hash: string; number: number }>;
    getUnsafeApi(): UntypedHonourApi;
    rawQuery(storageKey: string, options: At): Promise<string | null>;
}

/** A People chain client whose Honour storage is read untyped. */
export interface HonourUntypedChain {
    raw: { individuality: UntypedHonourClient };
}

/** The entries of an untyped api that {@link readHonourStorage} reads. */
interface UntypedHonour {
    Honour: {
        Tally: { getValues(keys: [string][], options: At): Promise<unknown[]> };
        Counts: { getValues(keys: [string][], options: At): Promise<unknown[]> };
    };
}

/** A subject's score without the block it was read at. */
export type ScoreEntry = Omit<HonourTally, "at">;

/** What {@link readHonourStorage} reads; `null` for a part not asked for or not available. */
export interface HonourStorageRead {
    scores: ScoreEntry[] | null;
    counts: HonourCounts[] | null;
}

/**
 * The untyped client of `chain`, or `undefined` for a client without
 * `getUnsafeApi` and `rawQuery`, which can only read `Honour.Tally` typed.
 */
export function untypedClient(chain: {
    raw: { individuality: object };
}): UntypedHonourClient | undefined {
    const client = chain.raw.individuality as Partial<UntypedHonourClient>;
    return typeof client.getUnsafeApi === "function" && typeof client.rawQuery === "function"
        ? (client as UntypedHonourClient)
        : undefined;
}

/**
 * Read the scores and the counts of `subjectIds` at `block`, in their order,
 * from what the runtime there keeps:
 *
 * - With `Honour.Tally` in its metadata, the scores come from `Tally`.
 * - With `Honour.Counts` and without `Tally`, the scores come from `Counts`:
 *   `up - down - 1`, saturating at the bounds of an i32, as the pallet
 *   computes them. Until pallet-honour's storage version reaches
 *   {@link COUNTED_STORAGE_VERSION}, `Counts` misses votes, and the subjects
 *   it reached have lost their `Tally` entries, so the scores fail with
 *   {@link ReputationUnavailableError}: at the block that sets the new code,
 *   and while the counting migration runs.
 * - `counts` is `null` without `Counts`, and before that storage version.
 *
 * `undefined` when the client's untyped api reports no metadata compatibility,
 * as a client from another polkadot-api major may not: it cannot tell which
 * map the runtime keeps.
 */
export async function readHonourStorage(
    client: UntypedHonourClient,
    subjectIds: readonly SubjectId[],
    block: HonourSnapshot,
    signal: AbortSignal | undefined,
    want: { scores: boolean; counts: boolean },
): Promise<HonourStorageRead | undefined> {
    const at = block.blockHash;
    const api = client.getUnsafeApi();
    if (typeof api?.getStaticApis !== "function") return undefined;
    const { compat } = ((await abortable(api.getStaticApis({ at, signal }), signal)) ??
        {}) as UntypedStatics;
    if (typeof compat?.query !== "object" || compat.query === null) return undefined;
    // An untyped entry has no bindings to compare against, so polkadot-api
    // rates one the runtime has as Partial at best. The default level
    // (BackwardsCompatible) answers no on every runtime.
    const keeps = (entry: string) =>
        compat.query?.Honour?.[entry]?.isCompatible(CompatibilityLevel.Partial) ?? false;
    const keepsTally = keeps("Tally");
    const keepsCounts = keeps("Counts");
    // No subjects need no storage, at any block.
    if (subjectIds.length === 0) {
        return { scores: want.scores ? [] : null, counts: want.counts && keepsCounts ? [] : null };
    }
    if (want.scores && !keepsTally && !keepsCounts) {
        throw new ReputationError(
            `The runtime at block #${block.blockNumber} keeps no Honour scores`,
        );
    }
    const readTally = want.scores && keepsTally;
    // Without Tally, the scores come from the counts.
    const readCounts = keepsCounts && (want.counts || (want.scores && !keepsTally));
    const query = (api.query as UntypedHonour).Honour;
    const keys = subjectIds.map((subjectId): [string] => [subjectId]);
    const [tallyValues, countValues, version] = await Promise.all([
        readTally ? abortable(query.Tally.getValues(keys, { at, signal }), signal) : undefined,
        readCounts ? abortable(query.Counts.getValues(keys, { at, signal }), signal) : undefined,
        readCounts ? storageVersion(client, at, signal) : undefined,
    ]);
    signal?.throwIfAborted();
    const counts =
        version !== undefined && version >= COUNTED_STORAGE_VERSION
            ? lineUp(countValues, subjectIds, "Honour counts").map((value, index) =>
                  toCounts(subjectIds[index], value),
              )
            : null;
    let scores: ScoreEntry[] | null = null;
    if (want.scores) {
        if (readTally) {
            scores = lineUp(tallyValues, subjectIds, "Honour tallies").map((value, index) =>
                toScore(subjectIds[index], value),
            );
        } else if (counts) {
            scores = counts.map(scoreFromCounts);
        } else {
            throw new ReputationUnavailableError(
                `Honour.Counts does not hold every vote at block #${block.blockNumber}: pallet-honour's storage version there is ${version}, and it counts them until version ${COUNTED_STORAGE_VERSION}. Read again once its counting migration has run.`,
            );
        }
    }
    return { scores, counts: want.counts ? counts : null };
}

/** pallet-honour's storage version at `at`. */
async function storageVersion(
    client: UntypedHonourClient,
    at: string,
    signal: AbortSignal | undefined,
): Promise<number> {
    const raw = await abortable(
        client.rawQuery(HONOUR_STORAGE_VERSION_KEY, { at, signal }),
        signal,
    );
    if (raw == null) return 0;
    if (typeof raw !== "string" || !U16_LE.test(raw)) {
        throw new ReputationDecodeError(
            "pallet-honour's storage version must be a 16-bit unsigned integer",
        );
    }
    return Number.parseInt(raw.slice(4, 6) + raw.slice(2, 4), 16);
}

function lineUp(values: unknown, subjectIds: readonly SubjectId[], what: string): unknown[] {
    if (!Array.isArray(values) || values.length !== subjectIds.length) {
        throw new ReputationDecodeError(`${what} must answer every subject in order`);
    }
    return values;
}

/** A score from `Honour.Tally`. A missing entry has the pallet's default score, -1. */
export function toScore(subjectId: SubjectId, value: unknown): ScoreEntry {
    if (
        value !== undefined &&
        (typeof value !== "number" ||
            !Number.isInteger(value) ||
            value < I32_MIN ||
            value > I32_MAX)
    ) {
        throw new ReputationDecodeError("Honour tally must be a signed 32-bit integer");
    }
    return {
        subjectId,
        score: value === undefined ? DEFAULT_SCORE : value,
        hasStoredTally: value !== undefined,
    };
}

/** Counts from `Honour.Counts`. A missing entry has no votes. */
function toCounts(subjectId: SubjectId, value: unknown): HonourCounts {
    if (value == null) return { subjectId, up: 0, down: 0, hasStoredCounts: false };
    // Metadata compatibility only proves the entry exists: untyped, any value
    // layout rates as identical. Check the layout here.
    const { up, down } = (typeof value === "object" ? value : {}) as Record<string, unknown>;
    if (!isU32(up) || !isU32(down)) {
        throw new ReputationDecodeError(
            "Honour counts must hold up and down as 32-bit unsigned integers",
        );
    }
    return { subjectId, up, down, hasStoredCounts: true };
}

/** The score the pallet derives from a subject's counts. */
function scoreFromCounts({ subjectId, up, down, hasStoredCounts }: HonourCounts): ScoreEntry {
    const score = Math.min(I32_MAX, Math.max(I32_MIN, up - down + DEFAULT_SCORE));
    return { subjectId, score, hasStoredTally: hasStoredCounts };
}

function isU32(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= U32_MAX;
}

// Some reads take no signal argument. Stop waiting when the caller aborts.
export function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return operation;
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        operation.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (cause) => {
                signal.removeEventListener("abort", onAbort);
                reject(cause);
            },
        );
        if (signal.aborted) onAbort();
    });
}
