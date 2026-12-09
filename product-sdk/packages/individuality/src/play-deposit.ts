// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `Game.PlayDepositAmount`, which People runtimes from individuality-community#284 on
 * no longer have. There `Game.sign_up_with_account` takes an active player only, and a
 * new or archived account signs up as a lite or full person. The read uses the unsafe
 * API, so it works whichever descriptors built the typed API, and answers `null` on a
 * runtime without the entry.
 */
import { parseChainEntryError } from "@parity/product-sdk-errors";

import type { ReadAt } from "./pinned.js";
import type { UnsafeApiClient } from "./players.js";

/** `Game.PlayDepositAmount` on the unsafe API. */
export interface PlayDepositEntry {
    getValue: (options: ReadAt) => Promise<bigint>;
}

/** The raw client the play deposit is read through. */
export interface PlayDepositChain {
    raw: { individuality: UnsafeApiClient };
}

const ENTRY = "Game.PlayDepositAmount";

export function playDepositEntry(client: UnsafeApiClient): PlayDepositEntry {
    const api = client.getUnsafeApi() as {
        query: { Game: { PlayDepositAmount: PlayDepositEntry } };
    };
    return api.query.Game.PlayDepositAmount;
}

/**
 * What `Game.sign_up_with_account` holds from a new or archived account at `at`, or
 * `null` on a runtime without the deposit sign-up.
 */
export async function readPlayDeposit(chain: PlayDepositChain, at: ReadAt): Promise<bigint | null> {
    try {
        return await playDepositEntry(chain.raw.individuality).getValue(at);
    } catch (cause) {
        // PAPI's error for an entry the runtime lacks. Anything else is a failed read.
        const failure = parseChainEntryError(cause);
        if (failure?.reason === "absent" && failure.entry === ENTRY) return null;
        throw cause;
    }
}

if (import.meta.vitest) {
    const { expect, test } = import.meta.vitest;

    const AT: ReadAt = { at: `0x${"11".repeat(32)}` };
    const chainWith = (getValue: PlayDepositEntry["getValue"]): PlayDepositChain => ({
        raw: {
            individuality: {
                getUnsafeApi: () => ({ query: { Game: { PlayDepositAmount: { getValue } } } }),
            },
        },
    });

    test("reads the deposit at the block it is given", async () => {
        const seen: ReadAt[] = [];
        const chain = chainWith(async (options) => {
            seen.push(options);
            return 20_000_000_000n;
        });
        expect(await readPlayDeposit(chain, AT)).toBe(20_000_000_000n);
        expect(seen).toEqual([AT]);
    });

    test("a runtime without the entry has no deposit sign-up", async () => {
        // Verbatim from polkadot-api 3.2.1 against a runtime without the entry.
        const chain = chainWith(async () => {
            throw new Error("Runtime entry Storage(Game.PlayDepositAmount) not found");
        });
        expect(await readPlayDeposit(chain, AT)).toBeNull();
    });

    test.each([
        "Runtime entry Storage(Game.Players) not found",
        "Incompatible runtime entry Storage(Game.PlayDepositAmount)",
        "node down",
    ])("any other failure is a failed read: %s", async (message) => {
        const chain = chainWith(async () => {
            throw new Error(message);
        });
        await expect(readPlayDeposit(chain, AT)).rejects.toThrow(message);
    });
}
