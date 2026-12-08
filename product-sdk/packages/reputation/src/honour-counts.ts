// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { err, normalizeError, ok, type Result } from "@parity/result";
import { CompatibilityLevel } from "polkadot-api";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";
import {
    abortable,
    checkSnapshot,
    checkSubjectId,
    type FinalizedBlocks,
    type HonourSnapshot,
    type HonourTalliesChain,
    type HonourTally,
    MAX_HONOUR_TALLY_READ_IDS,
    type ReadHonourTallyOptions,
    readFinalizedSnapshot,
    type SubjectId,
    toTally,
} from "./honour.js";

/**
 * Up and down votes on a subject, from `Honour.Counts`. A subject without an
 * entry has none: the runtime removes the entry when both return to 0.
 */
export interface HonourCounts {
    subjectId: SubjectId;
    up: number;
    down: number;
    /** Whether the chain holds an entry. A missing one reads as 0 and 0. */
    hasStoredCounts: boolean;
}

/** A subject's net score from `Honour.Tally`, read with others at one block. */
export type HonourTallyEntry = Omit<HonourTally, "at">;

/** Counts of many subjects at one block, lined up with the subjects asked for. */
export interface HonourCountsPage {
    at: HonourSnapshot;
    /**
     * `null` when the runtime at `at` keeps no counts, or its counts may be
     * incomplete there: `at` sets new code whose migrations have not run yet,
     * or a multi-block migration is running at `at`.
     */
    counts: HonourCounts[] | null;
}

/** Scores and counts of many subjects at one block, lined up with the subjects asked for. */
export interface HonourReads extends HonourCountsPage {
    tallies: HonourTallyEntry[];
}

type At = { at: string; signal?: AbortSignal };

/** What PAPI's compatibility helpers say about one entry. */
interface EntryCompat {
    isCompatible(from?: CompatibilityLevel): boolean;
}

/** The parts of an untyped api's static apis that {@link countsAt} reads. */
type UntypedStatics = {
    compat?: { query?: Record<string, Record<string, EntryCompat | undefined> | undefined> };
    constants?: { System?: { Version?: RuntimeVersion } };
};

/** The runtime version, as `System.Version` and `System.LastRuntimeUpgrade` hold it. */
type RuntimeVersion = { spec_name?: unknown; spec_version?: unknown };

/**
 * The untyped part of a People chain client that the counts reads use.
 * `Counts` came with a runtime upgrade that generated bindings predate, so it
 * is read untyped, through `getUnsafeApi()`.
 */
interface UntypedHonourApi {
    // polkadot-api types an untyped api's `compat`, `constants` and `query`
    // loosely (`unknown`, mapped types over `any`), so a real client fits only
    // if these are `unknown` too. `countsAt` narrows them.
    getStaticApis(options: At): Promise<{ compat: unknown; constants?: unknown }>;
    query: unknown;
}

/** The entries of an untyped api that {@link countsAt} reads. */
interface UntypedHonour {
    Honour: { Counts: { getValues(keys: [string][], options: At): Promise<unknown[]> } };
    MultiBlockMigrations: { Cursor: { getValue(options: At): Promise<unknown> } };
    System: { LastRuntimeUpgrade: { getValue(options: At): Promise<unknown> } };
}

/** The part of a People chain client that {@link readHonourCounts} uses. */
export interface HonourCountsChain extends FinalizedBlocks {
    raw: {
        individuality: {
            getFinalizedBlock(): Promise<{ hash: string; number: number }>;
            getUnsafeApi(): UntypedHonourApi;
        };
    };
}

/** The part of a People chain client that {@link readHonour} uses. */
export type HonourReadsChain = HonourTalliesChain & HonourCountsChain;

const U32_MAX = 4_294_967_295;

/**
 * Read the up and down votes of `subjectIds` at one block, in their order.
 *
 * `counts` is `null`, an answer rather than an error, when the runtime at that
 * block keeps no `Honour.Counts`, and while they may be incomplete: at a block
 * that sets new code (its `System.LastRuntimeUpgrade` still names the old
 * runtime), and while a multi-block migration runs. Whether the runtime keeps
 * them comes from its metadata, before any read.
 */
export async function readHonourCounts(
    chain: HonourCountsChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourCountsPage, ReputationError>> {
    try {
        checkSubjectIds(subjectIds);
        const { signal } = options;
        const snapshot = await snapshotOf(chain, options);
        const counts = await countsAt(chain, subjectIds, snapshot, signal);
        signal?.throwIfAborted();
        return ok({ at: snapshot, counts });
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/**
 * Read the scores and the up and down votes of `subjectIds` at one block, in
 * their order: one storage request per map, both at the same block, so a score
 * and its counts come from the same state.
 *
 * `counts` is `null` as for {@link readHonourCounts}. The values are what the
 * chain holds. The runtime keeps `score == up - down - 1` for each subject,
 * unless it logged a count error or the score saturated;
 * {@link honourCountsMatchScore} checks it.
 *
 * A `Counts` value that is not two u32s fails the whole read with
 * {@link ReputationDecodeError}. To keep the scores then, read them with
 * {@link readHonourTallies} and pass their `at` to {@link readHonourCounts}.
 */
export async function readHonour(
    chain: HonourReadsChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourReads, ReputationError>> {
    try {
        checkSubjectIds(subjectIds);
        const { signal } = options;
        const snapshot = await snapshotOf(chain, options);
        const [rawScores, counts] = await Promise.all([
            abortable(
                chain.individuality.query.Honour.Tally.getValues(
                    subjectIds.map((subjectId) => [subjectId]),
                    { at: snapshot.blockHash, signal },
                ),
                signal,
            ),
            countsAt(chain, subjectIds, snapshot, signal),
        ]);
        signal?.throwIfAborted();
        if (!Array.isArray(rawScores) || rawScores.length !== subjectIds.length) {
            throw new ReputationDecodeError("Honour tallies must answer every subject in order");
        }
        const tallies = subjectIds.map((subjectId, index) => {
            const { at: _at, ...entry } = toTally(subjectId, rawScores[index], snapshot);
            return entry;
        });
        return ok({ at: snapshot, tallies, counts });
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/**
 * Whether a subject's counts agree with its score as the runtime keeps them:
 * `score == up - down - 1`. Counts read during a backfill or from a layout
 * this package does not know fail it, and so does a subject whose counts the
 * runtime could not lower (it logs an error and keeps 0) or whose score
 * saturated.
 */
export function honourCountsMatchScore(
    score: number,
    counts: Pick<HonourCounts, "up" | "down">,
): boolean {
    return score === counts.up - counts.down - 1;
}

/** The same limits as {@link readHonourTallies}: an array of at most {@link MAX_HONOUR_TALLY_READ_IDS} valid ids. */
function checkSubjectIds(subjectIds: readonly SubjectId[]): void {
    if (!Array.isArray(subjectIds) || subjectIds.length > MAX_HONOUR_TALLY_READ_IDS) {
        throw new ReputationInputError(
            `Read at most ${MAX_HONOUR_TALLY_READ_IDS} Honour subject IDs per call`,
        );
    }
    subjectIds.forEach(checkSubjectId);
}

async function snapshotOf(
    chain: FinalizedBlocks,
    { at, signal }: ReadHonourTallyOptions,
): Promise<HonourSnapshot> {
    signal?.throwIfAborted();
    const snapshot =
        at === undefined || at === "finalized"
            ? await readFinalizedSnapshot(chain, signal)
            : checkSnapshot(at);
    signal?.throwIfAborted();
    return snapshot;
}

/** `Honour.Counts` of `subjectIds` at `snapshot`, or `null` when unavailable there. */
async function countsAt(
    chain: HonourCountsChain,
    subjectIds: readonly SubjectId[],
    snapshot: HonourSnapshot,
    signal: AbortSignal | undefined,
): Promise<HonourCounts[] | null> {
    const at = snapshot.blockHash;
    const api = chain.raw.individuality.getUnsafeApi();
    const query = api.query as UntypedHonour;
    const { compat, constants } = (await abortable(
        api.getStaticApis({ at, signal }),
        signal,
    )) as UntypedStatics;
    // An untyped entry has no bindings to compare against, so polkadot-api
    // rates one the runtime has as Partial at best. The default level
    // (BackwardsCompatible) answers no on every runtime.
    const has = (pallet: string, entry: string) =>
        compat?.query?.[pallet]?.[entry]?.isCompatible(CompatibilityLevel.Partial) ?? false;
    if (!has("Honour", "Counts")) return null;
    const read = (entry: { getValue(options: At): Promise<unknown> }) =>
        abortable(entry.getValue({ at, signal }), signal);
    const [values, cursor, lastUpgrade] = await Promise.all([
        abortable(
            query.Honour.Counts.getValues(
                subjectIds.map((subjectId) => [subjectId]),
                { at, signal },
            ),
            signal,
        ),
        // A migration that backfills Counts runs over several blocks.
        has("MultiBlockMigrations", "Cursor") ? read(query.MultiBlockMigrations.Cursor) : undefined,
        has("System", "LastRuntimeUpgrade") ? read(query.System.LastRuntimeUpgrade) : NOT_READ,
    ]);
    if (cursor != null) return null;
    // The block that sets new code already has its metadata, Counts included,
    // but its migrations start in the next block. Until then the runtime's
    // last upgrade still names the old version.
    if (lastUpgrade !== NOT_READ && !sameVersion(lastUpgrade, constants?.System?.Version)) {
        return null;
    }
    if (!Array.isArray(values) || values.length !== subjectIds.length) {
        throw new ReputationDecodeError("Honour counts must answer every subject in order");
    }
    return subjectIds.map((subjectId, index) => toCounts(subjectId, values[index]));
}

const NOT_READ = Symbol("not read");

/** Whether the runtime's last upgrade names `current`, the block's own runtime version. */
function sameVersion(lastUpgrade: unknown, current: RuntimeVersion | undefined): boolean {
    if (current === undefined) return true; // nothing to compare against
    const last = lastUpgrade as RuntimeVersion | null | undefined;
    return last?.spec_version === current.spec_version && last?.spec_name === current.spec_name;
}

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

function isU32(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= U32_MAX;
}
