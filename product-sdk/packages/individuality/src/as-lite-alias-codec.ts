// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The `PeopleLiteAuth` transaction extension, encoded from the chain's own
 * metadata.
 *
 * `PeopleLiteAuth` is the lite-personhood peer of `AsPerson`: the same
 * pipeline, the same `Option`-of-an-info-enum layout, and the same
 * `(proof, ringIndex, revision, context)` tuple on its proof variants. All
 * three traps documented at the top of `as-person-codec.ts` apply here
 * unchanged, including the field-list one: the field list encoded here has a
 * `RevisionIndex` in both proof variants, which older runtimes lack, so
 * every value is round-tripped through the codec built from the blob actually
 * being signed against, and a chain declaring a different field list is a loud
 * `AsPersonError` rather than a structurally plausible wrong encoding.
 *
 * One variant is deliberately absent. `AsLitePerson` authenticates the
 * canonical lite account itself, which stays in host custody, so no
 * product-side signer can ever be that origin.
 */
import { bytesToHex } from "@parity/product-sdk-utils";

import {
    type ExtensionPipeline,
    checkContext,
    checkProof,
    encodeChecked,
} from "./as-person-codec.js";

/** Metadata identifier of the extension this module encodes. */
export const PEOPLE_LITE_AUTH = "PeopleLiteAuth";

/**
 * The `PeopleLiteAuthData` value to put in the extension, before encoding.
 *
 * Byte fields are `Uint8Array` throughout, including the 32-byte context. The
 * split PAPI wants between bytes and hex strings is an encoding detail and is
 * handled in {@link encodePeopleLiteAuthInfo}.
 */
export type PeopleLiteAuthValue =
    /** Signed by an account already bound to the lite alias. Needs no proof. */
    | { tag: "AsLiteAliasWithAccount"; nonce: number }
    /** No signature. The chain accepts this only for `PeopleLite.set_alias_account`. */
    | {
          tag: "AsLiteAliasWithProof";
          proof: Uint8Array;
          ringIndex: number;
          revision: number;
          context: Uint8Array;
      }
    /** Signed, and moves the stored alias binding to the ring revision in force now. */
    | {
          tag: "AsLiteAliasWithAccountRevised";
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

/** Map a domain value onto the positional shape the chain's own codec expects. */
function toDynamicEnum(value: PeopleLiteAuthValue): DynamicEnum {
    // Field order is the metadata's, and the context goes in as hex because the
    // chain types it as a fixed-size array. See trap 2 in `as-person-codec.ts`.
    switch (value.tag) {
        case "AsLiteAliasWithAccount":
            return { type: value.tag, value: value.nonce };
        case "AsLiteAliasWithProof":
            return {
                type: value.tag,
                value: [
                    checkProof(value.proof),
                    value.ringIndex,
                    value.revision,
                    `0x${bytesToHex(checkContext(value.context))}`,
                ],
            };
        case "AsLiteAliasWithAccountRevised":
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
 * Encode `Some(PeopleLiteAuthData)` for the extension's declared type.
 *
 * @throws {AsPersonError} when the chain does not declare `PeopleLiteAuth`, or
 *   when the value does not round-trip through the chain's own codec — which
 *   is also how a chain declaring the pre-revision field list rejects the
 *   revision-carrying variants here.
 */
export function encodePeopleLiteAuthInfo(
    pipeline: ExtensionPipeline,
    value: PeopleLiteAuthValue,
): Uint8Array {
    return encodeChecked(
        pipeline.codec(pipeline.slot(PEOPLE_LITE_AUTH).type),
        toDynamicEnum(value),
    );
}

if (import.meta.vitest) {
    const { describe, expect, test } = import.meta.vitest;
    const { readExtensionPipeline } = await import("./as-person-codec.js");
    const { AsPersonError } = await import("./errors.js");
    const { OLDER_PEOPLE_RUNTIME, findPeopleRuntimesDeclaring, removeExtension } = await import(
        "./metadata-harness.js"
    );

    // Its proof variants have no RevisionIndex field, so it is a real negative
    // case for the field list.
    const OLDER_PEOPLE = readExtensionPipeline(OLDER_PEOPLE_RUNTIME);

    /** Local hex formatter, deliberately not the one the code under test uses. */
    const hex = (bytes: Uint8Array) =>
        `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

    /** 32 distinct non-zero bytes, so a truncated or zeroed context is obvious. */
    const CONTEXT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const CONTEXT_HEX = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
    const PROOF = Uint8Array.from([0xaa, 0xbb, 0xcc]);

    describe.each(findPeopleRuntimesDeclaring(PEOPLE_LITE_AUTH))(
        "encodePeopleLiteAuthInfo on $network",
        ({ metadata }) => {
            const pipeline = readExtensionPipeline(metadata);
            const [, decode] = pipeline.codec(pipeline.slot(PEOPLE_LITE_AUTH).type);

            test("encodes every variant so the chain's own codec reads back each field", () => {
                // The revision field is the one an upstream-derived encoder omits,
                // and the full 32-byte context is what a Uint8Array mangles.
                const values = [
                    { tag: "AsLiteAliasWithAccount", nonce: 7 },
                    {
                        tag: "AsLiteAliasWithProof",
                        proof: PROOF,
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT,
                    },
                    {
                        tag: "AsLiteAliasWithAccountRevised",
                        nonce: 9,
                        proof: PROOF,
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT,
                    },
                ] as const;
                expect(
                    values.map((value) => decode(encodePeopleLiteAuthInfo(pipeline, value))),
                ).toEqual([
                    { type: "AsLiteAliasWithAccount", value: 7 },
                    { type: "AsLiteAliasWithProof", value: [PROOF, 4, 5, `0x${CONTEXT_HEX}`] },
                    {
                        type: "AsLiteAliasWithAccountRevised",
                        value: [9, PROOF, 4, 5, `0x${CONTEXT_HEX}`],
                    },
                ]);
            });

            test("rejects a context that is not 32 bytes", () => {
                // The round-trip guard provably cannot catch this: PAPI's fixed-size
                // codec validates no width. Same guard, same reason as AsPerson.
                for (const length of [0, 31, 33, 64]) {
                    expect(() =>
                        encodePeopleLiteAuthInfo(pipeline, {
                            tag: "AsLiteAliasWithProof",
                            proof: PROOF,
                            ringIndex: 4,
                            revision: 5,
                            context: new Uint8Array(length),
                        }),
                    ).toThrow(AsPersonError);
                }
            });

            test("rejects an empty proof", () => {
                expect(() =>
                    encodePeopleLiteAuthInfo(pipeline, {
                        tag: "AsLiteAliasWithProof",
                        proof: new Uint8Array(),
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT,
                    }),
                ).toThrow(AsPersonError);
            });

            test("never puts the value in the error message", () => {
                // A contextual alias is pseudonymous identity. It must not reach a
                // log line through a thrown message.
                try {
                    encodePeopleLiteAuthInfo(pipeline, {
                        tag: "AsLiteAliasWithProof",
                        proof: PROOF,
                        ringIndex: 4,
                        revision: 5,
                        context: CONTEXT.slice(0, 31),
                    });
                    expect.unreachable("should have thrown");
                } catch (error) {
                    expect((error as Error).message).not.toContain("0102");
                    expect((error as Error).message).not.toContain("aabbcc");
                }
            });
        },
    );

    describe("encodePeopleLiteAuthInfo", () => {
        test("rejects a proof variant on a chain without the revision field", () => {
            // The older runtime's PeopleLiteAuthData has no RevisionIndex. An
            // encoder that guessed the field list would emit a value that looks
            // valid there; the round trip through the chain's own codec turns
            // that into a clear error instead.
            for (const value of [
                {
                    tag: "AsLiteAliasWithProof",
                    proof: PROOF,
                    ringIndex: 4,
                    revision: 5,
                    context: CONTEXT,
                },
                {
                    tag: "AsLiteAliasWithAccountRevised",
                    nonce: 9,
                    proof: PROOF,
                    ringIndex: 4,
                    revision: 5,
                    context: CONTEXT,
                },
            ] as const) {
                expect(() => encodePeopleLiteAuthInfo(OLDER_PEOPLE, value)).toThrow(AsPersonError);
            }
        });

        test("the account variant still encodes on that chain", () => {
            // Proves the rejection above is about the field list, not a blob
            // this encoder simply cannot work with.
            const bytes = encodePeopleLiteAuthInfo(OLDER_PEOPLE, {
                tag: "AsLiteAliasWithAccount",
                nonce: 7,
            });
            expect(hex(bytes)).toBe("0x010107000000");
        });

        test("throws for a chain that does not declare PeopleLiteAuth", () => {
            const pipeline = readExtensionPipeline(
                removeExtension(OLDER_PEOPLE_RUNTIME, PEOPLE_LITE_AUTH),
            );
            expect(() =>
                encodePeopleLiteAuthInfo(pipeline, { tag: "AsLiteAliasWithAccount", nonce: 1 }),
            ).toThrow(/does not declare the PeopleLiteAuth/);
        });
    });
}
