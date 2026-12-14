// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Test support for the Honour reads; not exported from the package.
import { CompatibilityLevel } from "polkadot-api";
import { vi } from "vitest";
import type { HonourChain, HonourSnapshot } from "./honour.js";

export const BLOCK = { hash: `0x${"12".repeat(32)}`, number: 42 };
export const AT: HonourSnapshot = { blockHash: BLOCK.hash, blockNumber: BLOCK.number };

/** The runtime of individuality-community#299: votes counted, no `Tally`. */
export const COUNTING = ["Honour.Counts"];
/** A runtime from before it: scores in `Tally`, no counts. */
export const TALLYING = ["Honour.Tally"];
/** pallet-honour's storage version once every vote is counted, little-endian. */
export const COUNTED = "0x0200";
/** The storage version before the counting migration completes. */
export const COUNTING_VOTES = "0x0100";

export interface FakeOptions {
    tallies?: unknown[];
    counts?: unknown[];
    /** Entries the runtime's metadata lists, as `Pallet.Entry`. */
    entries?: string[];
    /** pallet-honour's raw storage version; `null` when the chain holds none. */
    version?: unknown;
}

// What polkadot-api's untyped compatibility helpers answer: an entry the
// runtime has rates Partial (no bindings to compare against), an absent one
// Incompatible.
function compatOf(entries: string[]) {
    const query: Record<
        string,
        Record<string, { isCompatible: (from?: CompatibilityLevel) => boolean }>
    > = {};
    for (const name of entries) {
        const [pallet, entry] = name.split(".");
        query[pallet] ??= {};
        query[pallet][entry] = {
            isCompatible: (from = CompatibilityLevel.BackwardsCompatible) =>
                CompatibilityLevel.Partial >= from,
        };
    }
    return { query };
}

/** A People chain client whose raw client reads untyped, as a polkadot-api 3 client does. */
export function fakeChain({
    tallies = [],
    counts = [],
    entries = COUNTING,
    version = COUNTED,
}: FakeOptions = {}) {
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getTallies = vi.fn(async () => tallies);
    const getCounts = vi.fn(async () => counts);
    const rawQuery = vi.fn(async () => version as string | null);
    const getStaticApis = vi.fn(async () => ({ compat: compatOf(entries) }));
    const chain: HonourChain = {
        raw: {
            individuality: {
                getFinalizedBlock,
                getUnsafeApi: () => ({
                    getStaticApis,
                    query: {
                        Honour: {
                            Tally: { getValues: getTallies },
                            Counts: { getValues: getCounts },
                        },
                    },
                }),
                rawQuery,
            },
        },
    };
    return { chain, getFinalizedBlock, getTallies, getCounts, rawQuery, getStaticApis };
}

/** The chain shape 0.3.0 took: a typed `Honour.Tally` and a raw client without `getUnsafeApi`. */
export function typedOnlyChain() {
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getValues = vi.fn(async () => [3]);
    const chain = {
        individuality: { query: { Honour: { Tally: { getValue: vi.fn(), getValues } } } },
        raw: { individuality: { getFinalizedBlock } },
    } as unknown as HonourChain;
    return { chain, getFinalizedBlock, getValues };
}
