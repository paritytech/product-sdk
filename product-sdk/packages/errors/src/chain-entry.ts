// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Recognises PAPI's two errors for a runtime entry a client cannot use, so each
 * package can report them in its own error class.
 */

/** A runtime entry a PAPI client cannot use, as its error reports it. */
export interface ChainEntryFailure {
    /** `Storage`, `Tx`, `Constant`, `Event`, `RuntimeCall` or `ViewFn`; `null` when the message does not say. */
    kind: string | null;
    /** The entry, such as `Game.GameIndex`; `null` when the message does not carry it. */
    entry: string | null;
    /**
     * `absent`: the runtime has no such entry, so no descriptor could carry it.
     * `incompatible`: the descriptors lack the entry, or its shape differs from the runtime's.
     */
    reason: "absent" | "incompatible";
}

/**
 * The failure an `Incompatible (runtime) entry Kind(Entry)` or `Runtime entry
 * Kind(Entry) not found` error reports, or `null` for any other value. Matched
 * on message text, because PAPI raises a bare `Error` without a code for both.
 */
export function parseChainEntryError(cause: unknown): ChainEntryFailure | null {
    if (!(cause instanceof Error)) return null;
    const { message } = cause;
    let reason: ChainEntryFailure["reason"];
    if (/^Incompatible (runtime )?entry /.test(message)) reason = "incompatible";
    else if (message.startsWith("Runtime entry ") && message.endsWith(" not found"))
        reason = "absent";
    else return null;
    const entryMatch = /entry (\w+)\(([^)]+)\)/.exec(message);
    // polkadot-api calls a constant `Const` in one message and `Constant` in the other.
    const kind = entryMatch?.[1] === "Const" ? "Constant" : (entryMatch?.[1] ?? null);
    return { kind, entry: entryMatch?.[2] ?? null, reason };
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    describe("parseChainEntryError", () => {
        // Verbatim from `polkadot-api/dist/src/storage.js` and `get-call-data.js`.
        test("reads a descriptor that lacks the entry or drifted from the runtime", () => {
            expect(
                parseChainEntryError(
                    new Error("Incompatible runtime entry Storage(Scarcity.CollectionMetadata)"),
                ),
            ).toEqual({
                kind: "Storage",
                entry: "Scarcity.CollectionMetadata",
                reason: "incompatible",
            });
        });

        test("reads a runtime without the entry, of any kind", () => {
            expect(
                parseChainEntryError(
                    new Error("Runtime entry Tx(Game.sign_up_with_alias) not found"),
                ),
            ).toEqual({ kind: "Tx", entry: "Game.sign_up_with_alias", reason: "absent" });
        });

        test("a message reworded past the entry still reports, without the entry", () => {
            expect(parseChainEntryError(new Error("Incompatible runtime entry Storage("))).toEqual({
                kind: null,
                entry: null,
                reason: "incompatible",
            });
        });

        // Verbatim from polkadot-api 3.2.1's `constants.js`, `const-from-ctx.js` and `runtime-call.js`.
        test("reads constant and runtime API errors as polkadot-api words them", () => {
            expect(
                [
                    "Incompatible entry Const(Game.DefaultPhaseDurations)",
                    "Runtime entry Constant(Game.airdrop_event_id_base) not found",
                    "Runtime entry RuntimeCall(NftCreditsApi_nft_claim_credit_roots) not found",
                    "Incompatible runtime entry RuntimeCall(ReviveApi_call)",
                ].map((message) => parseChainEntryError(new Error(message))),
            ).toEqual([
                { kind: "Constant", entry: "Game.DefaultPhaseDurations", reason: "incompatible" },
                { kind: "Constant", entry: "Game.airdrop_event_id_base", reason: "absent" },
                {
                    kind: "RuntimeCall",
                    entry: "NftCreditsApi_nft_claim_credit_roots",
                    reason: "absent",
                },
                { kind: "RuntimeCall", entry: "ReviveApi_call", reason: "incompatible" },
            ]);
        });

        test("an unrelated error and a non-Error are left alone", () => {
            expect(parseChainEntryError(new Error("node unreachable"))).toBeNull();
            expect(
                parseChainEntryError("Incompatible runtime entry Storage(Scarcity.ItemDefs)"),
            ).toBeNull();
        });
    });
}
