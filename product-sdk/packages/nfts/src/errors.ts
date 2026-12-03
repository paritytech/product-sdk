// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-nfts`.
 *
 * Every read returns a `Result`, so these arrive on the `err` channel rather
 * than as throws: an unreachable node, an aborted signal, or the pinned block
 * leaving the follower window mid-read, each normalized into
 * {@link ProductNftsError} with the original cause attached.
 *
 * A collection that does not exist is **not** an error. `getCollectionItems`
 * answers `ok({ tag: "NotFound", ... })`, because the chain was asked and
 * answered.
 *
 * {@link NftsChainEntryError} is the one worth recognising by class. It means the
 * client cannot read an entry this package needs, which is a wiring fault in the
 * app rather than anything the chain did, and no retry will clear it.
 *
 * Narrow with `isErrorOf(e, NftsDecodeError)` from `@parity/result`, or
 * recognise any SDK error with `isSdkError(e)` from
 * `@parity/product-sdk-errors`.
 */
import {
    type ChainEntryFailure,
    type SdkError,
    parseChainEntryError,
} from "@parity/product-sdk-errors";

/**
 * Base class for errors raised by `@parity/product-sdk-nfts`.
 *
 * Implements the cross-package {@link SdkError} marker so `isSdkError(e)` also
 * recognizes it.
 */
export class ProductNftsError extends Error implements SdkError {
    readonly isSdkError = true as const;
    readonly source = "nfts";

    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "ProductNftsError";
    }
}

/**
 * A raw storage value did not match the shape the descriptor promised: an
 * `ItemSelection` variant this package does not know, or a metadata entry whose
 * value is neither raw bytes nor a `Binary` wrapper.
 *
 * **Messages must be fixed strings.** Never interpolate a decoded value into
 * one: item metadata is author-supplied content, and an error message is the
 * least controlled place it can end up. The entry that failed is identifiable
 * from the message text alone.
 */
export class NftsDecodeError extends ProductNftsError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "NftsDecodeError";
    }
}

/**
 * An id or index a read was given cannot address chain state.
 *
 * Collection ids and item indices are `u32`, and the PAPI codec truncates
 * rather than rejecting, so an unchecked `NaN` or `1.5` would read a real
 * collection and report it under the id the caller asked for. Refusing is the
 * only answer that cannot be mistaken for a catalogue. Instance ids are `u64`
 * and already integers as `bigint`s, but the range hazard is the same, so an
 * out-of-range one is refused through the same class.
 *
 * Which space the id missed follows from its type — collection ids and item
 * indices are `number`, instance ids are `bigint` — so the constructor keeps
 * the `(id, options?)` shape and cannot be handed a space that contradicts
 * the value.
 *
 * The message carries the value because it is caller input, not chain content.
 * The rule on {@link NftsDecodeError} is about author-supplied metadata.
 */
export class NftsIdError extends ProductNftsError {
    /** The value that could not address anything. */
    readonly id: number | bigint;

    constructor(id: number | bigint, options?: ErrorOptions) {
        super(
            typeof id === "bigint"
                ? `Instance id ${id} is not a u64. Instance ids are whole numbers from 0 to 2^64 - 1.`
                : `Collection id ${id} is not a u32. Ids and item indices are whole numbers from 0 to 2^32 - 1.`,
            options,
        );
        this.name = "NftsIdError";
        this.id = id;
    }
}

/**
 * An entry a read uses, a storage entry or a runtime API, cannot be used on the
 * client passed in.
 *
 * Either the descriptors do not carry the entry or the runtime does not, and the
 * message says which. Carries the entry as a field for programmatic handling,
 * the same shape as `GenesisMismatchError` in
 * `@parity/product-sdk-chain-client`.
 *
 * Naming the entry in the message is deliberate and does not contradict the rule
 * on {@link NftsDecodeError}: the entry is a pallet and storage name PAPI
 * reported, not chain content an author supplied.
 */
export class NftsChainEntryError extends ProductNftsError {
    /** The `Pallet.Entry` or runtime API `Api_method` in PAPI's message, or `null` when it has none. */
    readonly entry: string | null;

    constructor(message: string, entry: string | null, options?: ErrorOptions) {
        super(message, options);
        this.name = "NftsChainEntryError";
        this.entry = entry;
    }
}

function subject({ kind, entry }: ChainEntryFailure): string {
    return entry === null ? "An entry this read uses" : `${kind} entry ${entry}`;
}

/**
 * The two PAPI "entry not usable here" errors onto {@link NftsChainEntryError};
 * `null` for any other error, which the caller normalizes as usual.
 */
export function matchChainEntryError(cause: unknown): NftsChainEntryError | null {
    const failure = parseChainEntryError(cause);
    if (!failure) return null;
    const message =
        failure.reason === "incompatible"
            ? `${subject(failure)} is absent from the chain descriptors, or its shape drifted from the runtime. An app that prunes its own descriptors must whitelist every entry this package reads.`
            : `${subject(failure)} does not exist in the runtime. The chain does not run the pallet or runtime API this read uses.`;
    return new NftsChainEntryError(message, failure.entry, { cause });
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    describe("error hierarchy", () => {
        test("ProductNftsError carries the SdkError marker", () => {
            const error = new ProductNftsError("boom");
            expect(error).toBeInstanceOf(Error);
            expect(error.name).toBe("ProductNftsError");
            expect(error.isSdkError).toBe(true);
            expect(error.source).toBe("nfts");
        });

        test("NftsDecodeError extends the package base", () => {
            const error = new NftsDecodeError("unknown ItemSelection variant");
            expect(error).toBeInstanceOf(ProductNftsError);
            expect(error.name).toBe("NftsDecodeError");
            expect(error.source).toBe("nfts");
        });

        test("carries a cause when given one", () => {
            const cause = new Error("underlying");
            expect(new NftsDecodeError("boom", { cause }).cause).toBe(cause);
        });

        test("NftsIdError derives the id space from the value's type", () => {
            // A bigint is an instance id and a number a collection id or item
            // index, by the signatures of every read, so the message cannot be
            // made to contradict the value — and `options` stays the second
            // parameter, the shape every error here shares.
            const cause = new Error("underlying");
            const instance = new NftsIdError(1n << 64n, { cause });
            expect(instance.message).toContain("u64");
            expect(instance.cause).toBe(cause);
            expect(new NftsIdError(Number.NaN).message).toContain("u32");
        });
    });

    describe("matchChainEntryError", () => {
        // The two messages PAPI raises, verbatim from
        // `polkadot-api/dist/src/storage.js`.
        const incompatible = () =>
            new Error("Incompatible runtime entry Storage(Scarcity.CollectionMetadata)");
        const notFound = () => new Error("Runtime entry Storage(Scarcity.ItemDefs) not found");

        test("a pruned or drifted descriptor is recognised", () => {
            const cause = incompatible();
            const error = matchChainEntryError(cause);
            expect(error).toBeInstanceOf(NftsChainEntryError);
            expect(error?.cause).toBe(cause);
            expect(error?.entry).toBe("Scarcity.CollectionMetadata");
            expect(error?.message).toContain("Scarcity.CollectionMetadata");
        });

        test("a runtime without the entry is recognised", () => {
            const cause = notFound();
            const error = matchChainEntryError(cause);
            expect(error).toBeInstanceOf(NftsChainEntryError);
            expect(error?.cause).toBe(cause);
            expect(error?.entry).toBe("Scarcity.ItemDefs");
        });

        test("a runtime without the runtime API is recognised, without blaming a pallet", () => {
            const error = matchChainEntryError(
                new Error(
                    "Runtime entry RuntimeCall(NftCreditsApi_nft_claim_credit_roots) not found",
                ),
            );
            expect([error?.entry, error?.message]).toEqual([
                "NftCreditsApi_nft_claim_credit_roots",
                "RuntimeCall entry NftCreditsApi_nft_claim_credit_roots does not exist in the runtime. The chain does not run the pallet or runtime API this read uses.",
            ]);
        });

        test("the two causes do not report the same message", () => {
            expect(matchChainEntryError(incompatible())?.message).not.toBe(
                matchChainEntryError(notFound())?.message,
            );
        });

        test("a message PAPI reworded past the entry still reports", () => {
            // The entry is the only part parsed out, so losing it must not lose
            // the classification.
            const error = matchChainEntryError(new Error("Incompatible runtime entry Storage("));
            expect(error).toBeInstanceOf(NftsChainEntryError);
            expect(error?.entry).toBeNull();
            expect(error?.message).toContain("An entry this read uses");
        });

        test("an unrelated error is left alone", () => {
            expect(matchChainEntryError(new Error("node unreachable"))).toBeNull();
        });

        test("a non-Error is left alone", () => {
            expect(
                matchChainEntryError("Incompatible runtime entry Storage(Scarcity.ItemDefs)"),
            ).toBeNull();
        });
    });
}
