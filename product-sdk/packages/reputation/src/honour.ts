// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-utils";
import { err, normalizeError, ok, type Result } from "@parity/result";
import type { ProductId } from "@parity/truapi";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";
import {
    abortable,
    readHonourStorage,
    type StoredScore,
    type UntypedHonourClient,
    untypedClient,
} from "./honour-storage.js";

export type SubjectId = `0x${string}`;

/**
 * What an Honour vote is about, in the shape the host's `honour.vote` takes.
 * - `DotNs`: a product or a person, by their dotNS name, such as `chess.dot` or `alice.dot`.
 * - `Tag`: a word anyone can vote on, shared by every product, such as `rust`.
 * - `Item`: something that belongs to `scope`, by the scope's own `id`, such as
 *   item `item-8f3a` of `market.dot`.
 *
 * dotNS names are expected in the normalized form the host returns, such as
 * `asProductId("chess.dot")`. A name in another form hashes to a subject without votes.
 */
export type HonourSubject =
    | { tag: "DotNs"; value: ProductId }
    | { tag: "Tag"; value: string }
    | { tag: "Item"; value: { scope: ProductId; id: string } };

const DOTNS_PREFIX = "honour/subject/dotns:";
const TAG_PREFIX = "honour/subject/tag:";
const ITEM_PREFIX = "honour/subject/item:";
// ASCII only, so the character count is the byte count.
const TAG_PATTERN = /^[a-z0-9_-]{1,128}$/;
const ITEM_ID_PATTERN = /^[a-z0-9._/-]{1,128}$/;

/** The most subject ids {@link readHonour} reads in one call. */
export const MAX_HONOUR_TALLY_READ_IDS = 1000;

/**
 * The subject id the People chain keys scores by, `blake2b-256` of:
 * - `DotNs`: `"honour/subject/dotns:" ++ name`
 * - `Tag`: `"honour/subject/tag:" ++ tag`
 * - `Item`: `"honour/subject/item:" ++ scope ++ "/" ++ id`
 *
 * Fails with {@link ReputationInputError} for a tag or item id the host does
 * not vote on: not 1 to 128 bytes, or with characters outside `a-z`, `0-9`,
 * `-`, `_` (tag) or `a-z`, `0-9`, `-`, `.`, `_`, `/` (item id).
 */
export function honourSubjectId(subject: HonourSubject): Result<SubjectId, ReputationError> {
    try {
        return ok(hashSubject(buildSubjectPreimage(subject)));
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

function buildSubjectPreimage(subject: HonourSubject): string {
    const kind: string = subject.tag;
    switch (subject.tag) {
        case "DotNs":
            return DOTNS_PREFIX + subject.value;
        case "Tag":
            checkSubjectText(subject.value, TAG_PATTERN, "Honour tag", "a-z, 0-9, -, _");
            return TAG_PREFIX + subject.value;
        case "Item": {
            const { scope, id } = subject.value;
            checkSubjectText(id, ITEM_ID_PATTERN, "Honour item id", "a-z, 0-9, -, ., _, /");
            return `${ITEM_PREFIX}${scope}/${id}`;
        }
        default: {
            const unknown: never = subject;
            throw new ReputationInputError(`Unknown Honour subject kind: ${kind}`, {
                cause: unknown,
            });
        }
    }
}

function checkSubjectText(text: string, pattern: RegExp, label: string, charset: string): void {
    if (!pattern.test(text)) {
        throw new ReputationInputError(
            `${label} must be 1 to 128 bytes of ${charset}: ${JSON.stringify(text)}`,
        );
    }
}

function hashSubject(preimage: string): SubjectId {
    return `0x${bytesToHex(blake2b256(utf8ToBytes(preimage)))}`;
}

export interface HonourSnapshot {
    blockHash: string;
    blockNumber: number;
}

/**
 * A People chain client: every product-sdk chain client fits, and so does an
 * object whose `raw.individuality` is a polkadot-api 3 client. Honour is read
 * through that raw client, untyped, so the reads follow the runtime at the
 * read's block rather than the client's generated descriptors.
 */
export interface HonourChain {
    raw: { individuality: UntypedHonourClient };
}

/**
 * @deprecated Use {@link HonourChain}: every Honour read takes the same client.
 */
export type HonourTalliesChain = HonourChain;

export interface ReadHonourOptions {
    /** The block to read at: the finalized one by default, or a snapshot from an earlier read. */
    at?: "finalized" | HonourSnapshot;
    signal?: AbortSignal;
}

/** @deprecated Use {@link ReadHonourOptions}. */
export type ReadHonourTallyOptions = ReadHonourOptions;

/** A subject's score and votes. */
export interface HonourScore {
    subjectId: SubjectId;
    /**
     * The net score, a signed 32-bit integer. A subject without votes has -1,
     * which offsets the voter's own vote.
     */
    score: number;
    /**
     * The subject's up and down votes, 0 and 0 without votes. `null` where the
     * runtime keeps only the net score, in `Honour.Tally`.
     */
    votes: { up: number; down: number } | null;
}

/** The scores of many subjects at one block. */
export interface HonourScores {
    /** The block every score was read at. */
    at: HonourSnapshot;
    /** One entry per subject asked for, in the same order, duplicates included. */
    scores: HonourScore[];
}

/** @deprecated Returned by the deprecated {@link readHonourTally} and {@link readHonourTallies}. */
export interface HonourTally {
    subjectId: SubjectId;
    score: number;
    /**
     * Whether the chain holds an entry for the subject. Before
     * individuality-community#299 that is its `Honour.Tally` entry, which
     * exists when the score is not -1. After it, it is its `Honour.Counts`
     * entry, which exists when the subject has votes.
     */
    hasStoredTally: boolean;
    at: HonourSnapshot;
}

const HASH_32 = /^0x[0-9a-fA-F]{64}$/;

/**
 * Read the scores and votes of `subjectIds` at one block, at most
 * {@link MAX_HONOUR_TALLY_READ_IDS}, in their order.
 *
 * The runtime's metadata at that block decides where they come from:
 *
 * - A runtime that keeps `Honour.Tally` stores each score there, and `votes`
 *   is `null`.
 * - A runtime that counts votes in `Honour.Counts` (individuality-community#299)
 *   derives each score from them, as `up - down - 1`, saturating at the bounds
 *   of an i32.
 * - Between the two, at the block that sets the new code and while
 *   pallet-honour counts the votes into `Counts` (until its storage version
 *   reaches 2), the read fails with {@link ReputationUnavailableError}. Read
 *   again at a later block.
 *
 * A subject without an entry has the default score, -1, and 0 up and 0 down
 * votes where the runtime counts them. A stored value in another layout fails
 * the whole read with {@link ReputationDecodeError}.
 */
export async function readHonour(
    chain: HonourChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourOptions = {},
): Promise<Result<HonourScores, ReputationError>> {
    try {
        const { at, scores } = await readScores(chain, subjectIds, options, true);
        return ok({
            at,
            scores: scores.map(({ subjectId, score, votes }) => ({ subjectId, score, votes })),
        });
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/**
 * Read a subject's score at one block.
 *
 * @deprecated Use {@link readHonour} with `[subjectId]`. This reads both
 * runtimes as {@link readHonour} does.
 */
export async function readHonourTally(
    chain: HonourChain,
    subjectId: SubjectId,
    options: ReadHonourOptions = {},
): Promise<Result<HonourTally, ReputationError>> {
    const read = await readHonourTallies(chain, [subjectId], options);
    return read.ok ? ok(read.value[0]) : read;
}

/**
 * Read the scores of `subjectIds` at one block, in their order.
 *
 * @deprecated Use {@link readHonour}. This reads both runtimes as
 * {@link readHonour} does, and answers no subjects without reading the chain.
 */
export async function readHonourTallies(
    chain: HonourChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourOptions = {},
): Promise<Result<HonourTally[], ReputationError>> {
    try {
        checkSubjectIds(subjectIds);
        if (subjectIds.length === 0) return ok([]);
        const { at, scores } = await readScores(chain, subjectIds, options, false);
        return ok(
            scores.map(({ subjectId, score, hasEntry }) => ({
                subjectId,
                score,
                hasStoredTally: hasEntry,
                at,
            })),
        );
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/** The scores of `subjectIds` at the block `options` picks. */
async function readScores(
    chain: HonourChain,
    subjectIds: readonly SubjectId[],
    { at, signal }: ReadHonourOptions,
    votes: boolean,
): Promise<{ at: HonourSnapshot; scores: StoredScore[] }> {
    checkSubjectIds(subjectIds);
    signal?.throwIfAborted();
    const client = untypedClient(chain);
    const snapshot =
        at === undefined || at === "finalized"
            ? await readFinalizedSnapshot(client, signal)
            : checkSnapshot(at);
    signal?.throwIfAborted();
    const scores = await readHonourStorage(client, subjectIds, snapshot, signal, { votes });
    signal?.throwIfAborted();
    return { at: snapshot, scores };
}

/** An array of at most {@link MAX_HONOUR_TALLY_READ_IDS} valid subject ids. */
function checkSubjectIds(subjectIds: readonly SubjectId[]): void {
    if (!Array.isArray(subjectIds) || subjectIds.length > MAX_HONOUR_TALLY_READ_IDS) {
        throw new ReputationInputError(
            `Read at most ${MAX_HONOUR_TALLY_READ_IDS} Honour subject IDs per call`,
        );
    }
    subjectIds.forEach(checkSubjectId);
}

function checkSubjectId(subjectId: SubjectId): void {
    if (typeof subjectId !== "string" || !HASH_32.test(subjectId)) {
        throw new ReputationInputError("Subject ID must contain 32 bytes of hexadecimal data");
    }
}

async function readFinalizedSnapshot(
    client: Pick<UntypedHonourClient, "getFinalizedBlock">,
    signal?: AbortSignal,
): Promise<HonourSnapshot> {
    const block = await abortable(client.getFinalizedBlock(), signal);
    const snapshot = { blockHash: block?.hash, blockNumber: block?.number };
    if (!validSnapshot(snapshot)) {
        throw new ReputationDecodeError("Finalized block has an invalid hash or number");
    }
    return snapshot;
}

function checkSnapshot(at: HonourSnapshot): HonourSnapshot {
    if (!validSnapshot(at)) {
        throw new ReputationInputError("Snapshot must contain a block hash and block number");
    }
    return { ...at };
}

function validSnapshot(value: unknown): value is HonourSnapshot {
    if (typeof value !== "object" || value === null) return false;
    const snapshot = value as HonourSnapshot;
    return (
        typeof snapshot.blockHash === "string" &&
        HASH_32.test(snapshot.blockHash) &&
        Number.isSafeInteger(snapshot.blockNumber) &&
        snapshot.blockNumber >= 0
    );
}
