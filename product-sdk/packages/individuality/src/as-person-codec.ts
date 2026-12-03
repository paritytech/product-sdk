// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The `AsPerson` transaction extension, encoded from the chain's own metadata.
 *
 * Three traps live in this file. None of them is visible to the compiler, and
 * two of them fail silently.
 *
 * 1. **Encode from runtime metadata, never from a hand-written type.** The
 *    deployed `AsPersonInfo` and the one upstream in `polkadot-sdk` both have a
 *    variant named `AsPersonalAliasWithProof`, with different field lists: the
 *    deployed one carries a revision index, upstream does not. An encoder built
 *    from upstream emits a structurally plausible value with a field missing and
 *    no index mismatch to signal it. So every type id here is read from the blob
 *    the transaction is actually being signed against.
 * 2. **PAPI 2.x wants different JavaScript for two byte fields that look alike.**
 *    A `BoundedVec<u8>` takes a `Uint8Array`; a `[u8; 32]` takes a `0x` string.
 *    Hand either one the other form and it encodes without throwing, producing
 *    the wrong bytes. Callers of this module never see that: they pass bytes for
 *    both, and {@link encodeAsPersonInfo} converts. The round trip in
 *    {@link encodeChecked} catches a change to which field is which, but **not a
 *    wrong width on a fixed-size field**, because PAPI validates no width on
 *    encode or decode. That is why the context and proof lengths are checked
 *    explicitly further down.
 * 3. **The extension pipeline differs between chains that both have `AsPerson`.**
 *    A runtime declares one pipeline version or several, each with its own
 *    extensions in its own order. Nothing may assume a count, a position, or
 *    that any particular extension exists at all; which version is read is the hosts'
 *    rule, see {@link encodingPipelineVersion}.
 *
 * The pipeline reader is deliberately not `AsPerson`-specific: every
 * origin-modifying extension on this chain is bound the same way, so
 * {@link readExtensionPipeline} takes an identifier rather than hard-coding one.
 */
import { bytesToHex } from "@parity/product-sdk-utils";
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings";
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders";

import { AsPersonError } from "./errors.js";

/** Metadata identifier of the extension this module encodes. */
export const AS_PERSON = "AsPerson";

/**
 * The transaction-extension pipeline version a general transaction is encoded
 * with: the highest the chain declares.
 *
 * The rule is the hosts', not this package's. The Rust host core encodes the
 * highest declared version (`encoding_extension_version`, mirroring Subxt's
 * `transaction_extension_version_to_use_for_encoding`), and the implication
 * every proof signs opens with that version byte, so reading any other version
 * here would hash a payload the node never recomputes. A runtime that declares
 * one version, 0, as all metadata before V16 does, gives the same answer under
 * any rule.
 *
 * A runtime that declares several is where the rule matters: for example
 * version 0 as the plain pipeline a signed V4 extrinsic uses, and version 1
 * adding the origin extensions (`AsPerson`, `ScoreAsParticipant`,
 * `PeopleLiteAuth`, …), the only one a person-origin call can use. The
 * wrapping signers in `origin-extension.ts` put this version on the PAPI 3
 * payload, so the host is told the version the implication was built for
 * rather than inferring one.
 */
function encodingPipelineVersion(declared: number[]): number {
    if (declared.length === 0) {
        throw new AsPersonError("chain declares no transaction-extension pipeline");
    }
    return Math.max(...declared);
}

/** One extension as the metadata declares it. */
export interface ExtensionSlot {
    /** Metadata identifier, e.g. `"AsPerson"`. Not the Rust type name. */
    identifier: string;
    /** Type id of the value carried in the extrinsic body. */
    type: number;
    /** Type id of the implicit data: signed, never transmitted. */
    implicit: number;
}

/** An encoder and decoder pair for one metadata type id. */
export type TypeCodec = [(value: any) => Uint8Array, (bytes: Uint8Array) => any];

/**
 * One chain's transaction-extension pipeline, resolved from one metadata blob.
 *
 * Decoding the blob is the expensive part, so callers resolve this once per
 * signing attempt and share it between the encoder and the implication builder.
 */
export interface ExtensionPipeline {
    /** The version byte that opens the signed implication: the chain's highest, see above. */
    version: number;
    /** Every declared extension, in the order the chain encodes them. */
    extensions: ExtensionSlot[];
    /** Extrinsic versions the chain accepts, for a caller that picks a preamble. */
    supportedVersions: number[];
    /** Build a codec for a declared type id. */
    codec(typeId: number): TypeCodec;
    /** Position of `identifier` in {@link extensions}. Throws when absent. */
    indexOf(identifier: string): number;
    /** The slot for `identifier`. Throws when absent. */
    slot(identifier: string): ExtensionSlot;
}

/**
 * Read the transaction-extension pipeline out of a raw metadata blob.
 *
 * @param metadata - the raw metadata bytes, as carried in a PAPI 3 `TxPayloadV1`.
 * @throws {AsPersonError} when the chain declares no pipeline at all.
 */
export function readExtensionPipeline(metadata: Uint8Array): ExtensionPipeline {
    const unified = unifyMetadata(decAnyMetadata(metadata));
    const version = encodingPipelineVersion(
        Object.keys(unified.extrinsic.extensionsByVersion).map(Number),
    );

    const extensions: ExtensionSlot[] = unified.extrinsic.extensionsByVersion[version].map(
        (entry) => ({
            identifier: entry.identifier,
            type: entry.type,
            implicit: entry.additionalSigned,
        }),
    );

    const builder = getDynamicBuilder(getLookupFn(unified));

    function indexOf(identifier: string): number {
        const index = extensions.findIndex((slot) => slot.identifier === identifier);
        if (index === -1) {
            // The identifier is protocol metadata, not chain data about a person,
            // so naming it here is safe and it is the whole diagnostic value.
            throw new AsPersonError(`chain does not declare the ${identifier} extension`);
        }
        return index;
    }

    return {
        version,
        extensions,
        supportedVersions: [...unified.extrinsic.version],
        codec: (typeId) => builder.buildDefinition(typeId) as TypeCodec,
        indexOf,
        slot: (identifier) => extensions[indexOf(identifier)],
    };
}

/**
 * The `AsPersonInfo` value to put in the extension, before encoding.
 *
 * Byte fields are `Uint8Array` throughout, including the 32-byte context. The
 * split PAPI wants between bytes and hex strings is an encoding detail and is
 * handled in {@link encodeAsPersonInfo}.
 *
 * The two identity variants are absent on purpose. `AsPersonalIdentityWithProof`
 * needs a raw sr25519 signature over the implication hash, which no host call
 * currently produces, and `AsPersonalIdentityWithAccount` has no known consumer.
 */
export type AsPersonValue =
    /** Signed by an account already bound to the alias. Needs no proof. */
    | { tag: "AsPersonalAliasWithAccount"; nonce: number }
    /** No signature. The chain accepts this only for `People.set_alias_account`. */
    | {
          tag: "AsPersonalAliasWithProof";
          proof: Uint8Array;
          ringIndex: number;
          revision: number;
          context: Uint8Array;
      }
    /** Signed, and moves the stored alias to the ring revision in force now. */
    | {
          tag: "AsPersonalAliasWithAccountRevised";
          nonce: number;
          proof: Uint8Array;
          ringIndex: number;
          revision: number;
          context: Uint8Array;
      };

/** A PAPI dynamic-codec enum value: variant name plus positional fields. */
interface DynamicEnum {
    type: string;
    value: unknown;
}

/**
 * Width the metadata declares for `Context`, the proof context.
 *
 * A constant rather than a metadata lookup, and that is a deliberate trade with
 * one thing to know: **the round-trip guard cannot check this.** PAPI's
 * fixed-size codec validates no width, on encode or decode, so a 31-byte context
 * encodes to a 45-byte extension, decodes back to the same 31 bytes, and passes
 * {@link encodeChecked} while being a value the chain cannot read. That was
 * measured against the deployed blob, not assumed.
 *
 * So this check is the only guard, and the constant is held honest from the other
 * side: a test below reads the declared array length out of the deployed metadata
 * and fails if it is ever not 32.
 */
const CONTEXT_BYTES = 32;

/**
 * Sanity ceiling on the ring VRF proof.
 *
 * The chain declares the field as a `BoundedVec`, but the bound is a type
 * parameter with no type in the metadata, so the real maximum is not recoverable
 * and this cannot be exact. It exists because PAPI's byte encoder enforces no
 * bound at all: a 100 KB proof encodes cleanly into an extrinsic the node then
 * rejects on decode. A real bandersnatch ring VRF proof is under a kilobyte, so
 * this rejects nothing legitimate while turning a silent build into a local error.
 */
const PROOF_BYTES_MAX = 8 * 1024;

/** Reject a context the chain cannot read, before it becomes wrong bytes. */
export function checkContext(context: Uint8Array): Uint8Array {
    if (context.length !== CONTEXT_BYTES) {
        // The length, never the value: a contextual alias is pseudonymous
        // identity and must not reach a log line.
        throw new AsPersonError("proof context is not 32 bytes");
    }
    return context;
}

/** Reject a proof the chain will not accept, for the reasons on the constant. */
export function checkProof(proof: Uint8Array): Uint8Array {
    if (proof.length === 0) {
        throw new AsPersonError("ring VRF proof is empty");
    }
    if (proof.length > PROOF_BYTES_MAX) {
        throw new AsPersonError("ring VRF proof is larger than the chain will accept");
    }
    return proof;
}

/** Map a domain value onto the positional shape the chain's own codec expects. */
function toDynamicEnum(value: AsPersonValue): DynamicEnum {
    // Field order is the metadata's, and the context goes in as hex because the
    // chain types it as a fixed-size array. See trap 2 at the top of this file.
    switch (value.tag) {
        case "AsPersonalAliasWithAccount":
            return { type: value.tag, value: value.nonce };
        case "AsPersonalAliasWithProof":
            return {
                type: value.tag,
                value: [
                    checkProof(value.proof),
                    value.ringIndex,
                    value.revision,
                    `0x${bytesToHex(checkContext(value.context))}`,
                ],
            };
        case "AsPersonalAliasWithAccountRevised":
            return {
                type: value.tag,
                value: [
                    value.nonce,
                    checkProof(value.proof),
                    value.ringIndex,
                    value.revision,
                    `0x${bytesToHex(checkContext(value.context))}`,
                ],
            };
    }
}

/**
 * Reduce a codec value to a form two shapes can be compared in.
 *
 * Bytes and `0x` strings both collapse to lower-case hex, so a field the codec
 * wants as hex compares equal to the same field given as bytes. Numbers and
 * bigints collapse to decimal, so a `u64` decoded as a bigint compares equal to
 * the number it was encoded from.
 */
function canonical(value: unknown): unknown {
    if (value instanceof Uint8Array) return `0x${bytesToHex(value)}`;
    if (typeof value === "string") {
        return value.startsWith("0x") ? value.toLowerCase() : value;
    }
    if (typeof value === "number" || typeof value === "bigint") return `#${value}`;
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map(canonical);
    if (typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([key, inner]) => [key, canonical(inner)]),
        );
    }
    return value;
}

/**
 * Encode with a dynamic codec, then decode the bytes back and check the value
 * survived.
 *
 * PAPI's dynamic encoders accept the wrong JavaScript shape for several SCALE
 * types and emit wrong bytes rather than throwing, so encoding alone proves
 * nothing.
 *
 * Comparing the *decoded value against the input* is what catches that.
 * Comparing bytes does not: encoding a wrong shape and then decoding and
 * re-encoding those wrong bytes reproduces them exactly, because the codec is
 * self-consistent on whatever it managed to read. That was measured, not
 * assumed, and the two `encodeChecked` rejection tests below fail if this is
 * ever weakened back to a byte comparison.
 *
 * Generic on purpose. Every origin-modifying extension on this chain is encoded
 * the same way, so the guard belongs here rather than inside one encoder.
 *
 * @throws {AsPersonError} when the value does not survive the round trip.
 */
export function encodeChecked(codec: TypeCodec, value: unknown): Uint8Array {
    const [encode, decode] = codec;

    // Both halves inside the try. PAPI's dynamic codecs throw bare `TypeError`s
    // such as "inner[tag] is not a function" for a malformed value, and this
    // function is exported, so a consumer encoding another origin extension would
    // otherwise get an error naming neither this package nor their input.
    let bytes: Uint8Array;
    let decoded: unknown;
    try {
        bytes = encode(value);
        decoded = decode(bytes);
    } catch (cause) {
        throw new AsPersonError("extension value could not be encoded for this chain", { cause });
    }

    if (JSON.stringify(canonical(decoded)) !== JSON.stringify(canonical(value))) {
        // Deliberately no values in the message. A contextual alias is
        // pseudonymous identity, and an error string is the least controlled
        // place for it to end up.
        throw new AsPersonError("encoded extension value does not round-trip");
    }

    return bytes;
}

/**
 * Encode `Some(AsPersonInfo)` for the extension's declared type.
 *
 * @throws {AsPersonError} when the chain does not declare `AsPerson`, or when
 *   the value does not round-trip through the chain's own codec.
 */
export function encodeAsPersonInfo(pipeline: ExtensionPipeline, value: AsPersonValue): Uint8Array {
    return encodeChecked(pipeline.codec(pipeline.slot(AS_PERSON).type), toDynamicEnum(value));
}

/**
 * Read the account nonce back out of an already-encoded `CheckNonce` value.
 *
 * Two variants of `AsPersonInfo` carry the nonce a second time, and the chain
 * checks them against each other. Taking it from the slot PAPI already filled
 * is what makes disagreement impossible.
 *
 * @throws {AsPersonError} when the chain does not declare `CheckNonce`.
 */
export function decodeCheckNonce(pipeline: ExtensionPipeline, encoded: Uint8Array): number {
    const [, decode] = pipeline.codec(pipeline.slot("CheckNonce").type);
    return decode(encoded) as number;
}

if (import.meta.vitest) {
    const { describe, expect, test } = import.meta.vitest;
    const {
        OLDER_PEOPLE_RUNTIME,
        PINNED_PEOPLE_RUNTIMES,
        peopleRuntimesDeclaring,
        removeExtension,
    } = await import("./metadata-harness.js");

    /**
     * Local hex formatter, deliberately not the `bytesToHex` the code above uses.
     * A test asserting hex output should not share its formatter with the code
     * under test, and it keeps this package's fast test loop off a sibling.
     */
    const hex = (bytes: Uint8Array) =>
        `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

    /** 32 distinct non-zero bytes, so a truncated or zeroed context is obvious. */
    const CONTEXT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const CONTEXT_HEX = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
    const PROOF = Uint8Array.from([0xaa, 0xbb, 0xcc]);

    describe.each(PINNED_PEOPLE_RUNTIMES)("readExtensionPipeline on $network", ({ metadata }) => {
        const declared = unifyMetadata(decAnyMetadata(metadata)).extrinsic.extensionsByVersion;
        const pipeline = readExtensionPipeline(metadata);

        test("reads the highest pipeline version the chain declares", () => {
            expect(pipeline.version).toBe(Math.max(...Object.keys(declared).map(Number)));
        });

        test("lists that version's extensions in the order the chain declares them", () => {
            expect(pipeline.extensions).toEqual(
                declared[pipeline.version].map((entry) => ({
                    identifier: entry.identifier,
                    type: entry.type,
                    implicit: entry.additionalSigned,
                })),
            );
        });

        test("finds each extension at its own position", () => {
            for (const [index, slot] of pipeline.extensions.entries()) {
                expect([pipeline.indexOf(slot.identifier), pipeline.slot(slot.identifier)]).toEqual(
                    [index, slot],
                );
            }
        });
    });

    describe("readExtensionPipeline", () => {
        test("reads version 0 from a runtime that declares only that version", () => {
            expect(readExtensionPipeline(OLDER_PEOPLE_RUNTIME).version).toBe(0);
        });

        test("throws a named error for an extension the chain does not declare", () => {
            const pipeline = readExtensionPipeline(
                removeExtension(OLDER_PEOPLE_RUNTIME, AS_PERSON),
            );
            expect(() => pipeline.indexOf(AS_PERSON)).toThrow(AsPersonError);
            expect(() => pipeline.slot(AS_PERSON)).toThrow(/does not declare the AsPerson/);
            // The other extensions still resolve, so the error is about AsPerson only.
            expect(pipeline.slot("CheckNonce").identifier).toBe("CheckNonce");
        });
    });

    describe.each(peopleRuntimesDeclaring(AS_PERSON))(
        "encodeAsPersonInfo on $network",
        ({ metadata }) => {
            const pipeline = readExtensionPipeline(metadata);
            const [, decode] = pipeline.codec(pipeline.slot(AS_PERSON).type);

            test("encodes every variant so the chain's own codec reads back each field", () => {
                // The revision field is the one an upstream-derived encoder omits,
                // and the full 32-byte context is what a Uint8Array mangles.
                const values = [
                    { tag: "AsPersonalAliasWithAccount", nonce: 7 },
                    {
                        tag: "AsPersonalAliasWithProof",
                        proof: PROOF,
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT,
                    },
                    {
                        tag: "AsPersonalAliasWithAccountRevised",
                        nonce: 9,
                        proof: PROOF,
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT,
                    },
                ] as const;
                expect(values.map((value) => decode(encodeAsPersonInfo(pipeline, value)))).toEqual([
                    { type: "AsPersonalAliasWithAccount", value: 7 },
                    { type: "AsPersonalAliasWithProof", value: [PROOF, 4, 5, `0x${CONTEXT_HEX}`] },
                    {
                        type: "AsPersonalAliasWithAccountRevised",
                        value: [9, PROOF, 4, 5, `0x${CONTEXT_HEX}`],
                    },
                ]);
            });

            test("rejects a context that is not 32 bytes", () => {
                // encodeChecked provably cannot catch this: PAPI's fixed-size codec
                // validates no width, so a short context round-trips cleanly into an
                // extension one byte too short for the chain to read.
                for (const length of [0, 31, 33, 64]) {
                    expect(() =>
                        encodeAsPersonInfo(pipeline, {
                            tag: "AsPersonalAliasWithProof",
                            proof: PROOF,
                            ringIndex: 4,
                            revision: 5,
                            context: new Uint8Array(length),
                        }),
                    ).toThrow(AsPersonError);
                }
            });

            test("the chain declares the context as 32 bytes, the width the encoder checks", () => {
                // The round-trip guard cannot see a wrong width, so this checks
                // CONTEXT_BYTES against the metadata.
                const unified = unifyMetadata(decAnyMetadata(metadata));
                const lookup = new Map(unified.lookup.map((entry) => [entry.id, entry]));
                const asPersonInfo = lookup.get(
                    // AsPerson is a newtype over Option<AsPersonInfo>; walk in.
                    (
                        lookup.get(
                            (lookup.get(pipeline.slot(AS_PERSON).type)!.def as any).value[0].type,
                        )!.def as any
                    ).value[1].fields[0].type,
                )!;
                const contextField = (asPersonInfo.def as any).value.find(
                    (variant: any) => variant.name === "AsPersonalAliasWithProof",
                ).fields[3];
                const contextType = lookup.get(contextField.type)!;

                expect(contextField.typeName).toBe("Context");
                expect((contextType.def as any).tag).toBe("array");
                expect((contextType.def as any).value.len).toBe(32);
            });
        },
    );

    describe("encodeAsPersonInfo", () => {
        test("throws for a chain that does not declare AsPerson", () => {
            const pipeline = readExtensionPipeline(
                removeExtension(OLDER_PEOPLE_RUNTIME, AS_PERSON),
            );
            expect(() =>
                encodeAsPersonInfo(pipeline, { tag: "AsPersonalAliasWithAccount", nonce: 1 }),
            ).toThrow(AsPersonError);
        });
    });

    describe.each(peopleRuntimesDeclaring(AS_PERSON))(
        "encodeChecked on $network",
        ({ metadata }) => {
            const pipeline = readExtensionPipeline(metadata);
            const asPerson = () => pipeline.codec(pipeline.slot(AS_PERSON).type);

            test("returns the codec's own bytes for a value the codec round-trips", () => {
                const value = { type: "AsPersonalAliasWithAccount", value: 7 };
                expect(encodeChecked(asPerson(), value)).toEqual(asPerson()[0](value));
            });

            test("rejects a fixed-size field handed raw bytes instead of hex", () => {
                // The exact §3.4 trap. Without this guard PAPI emits 30 bytes of
                // garbage for a 46-byte value and raises nothing.
                expect(() =>
                    encodeChecked(asPerson(), {
                        type: "AsPersonalAliasWithProof",
                        value: [PROOF, 4, 5, CONTEXT],
                    }),
                ).toThrow(AsPersonError);
            });

            test("rejects a variable-length field handed hex instead of raw bytes", () => {
                expect(() =>
                    encodeChecked(asPerson(), {
                        type: "AsPersonalAliasWithProof",
                        value: [hex(PROOF), 4, 5, `0x${CONTEXT_HEX}`],
                    }),
                ).toThrow(AsPersonError);
            });

            test("reports a malformed value as this package's error, not a raw codec error", () => {
                // This function is exported, so a consumer encoding another origin
                // extension would otherwise see PAPI internals such as
                // "inner[tag] is not a function".
                for (const bad of [
                    { type: "NotAVariant", value: 1 },
                    { type: "AsPersonalAliasWithProof" },
                    { type: "AsPersonalAliasWithProof", value: [1] },
                    null,
                    "nope",
                ]) {
                    expect(() => encodeChecked(asPerson(), bad)).toThrow(AsPersonError);
                }
            });

            test("never puts the value in the error message", () => {
                // A contextual alias is pseudonymous identity. It must not reach a
                // log line through a thrown message.
                try {
                    encodeChecked(asPerson(), {
                        type: "AsPersonalAliasWithProof",
                        value: [PROOF, 4, 5, CONTEXT],
                    });
                    expect.unreachable("should have thrown");
                } catch (error) {
                    expect((error as Error).message).not.toContain(CONTEXT_HEX);
                    expect((error as Error).message).not.toContain("aabbcc");
                }
            });
        },
    );

    describe.each(PINNED_PEOPLE_RUNTIMES)("decodeCheckNonce on $network", ({ metadata }) => {
        const pipeline = readExtensionPipeline(metadata);
        const encodeNonce = (nonce: number) =>
            pipeline.codec(pipeline.slot("CheckNonce").type)[0](nonce);

        test("reads back the nonce the chain's CheckNonce codec put in the body", () => {
            // Compact encoding changes width at 64 and 16384, so the round trip
            // is checked across all three ranges rather than at one value.
            for (const nonce of [0, 1, 7, 63, 64, 16383, 16384, 4294967295]) {
                expect(decodeCheckNonce(pipeline, encodeNonce(nonce))).toBe(nonce);
            }
        });
    });
}
