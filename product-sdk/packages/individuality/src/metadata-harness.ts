// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test harness for metadata: the People runtimes the descriptors package pins,
 * and a frozen older one.
 *
 * Imported only from in-source test blocks, so no published entry contains it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { metadata } from "@polkadot-api/substrate-bindings";

import { readExtensionPipeline } from "./as-person-codec.js";

const PINNED_METADATA = new URL("../../descriptors/.papi/metadata/", import.meta.url);

/** A pinned metadata blob by file name without `.scale`, e.g. `paseo_asset_hub`. */
export function readPinnedMetadata(name: string): Uint8Array {
    return new Uint8Array(readFileSync(new URL(`${name}.scale`, PINNED_METADATA)));
}

/** A People runtime the descriptors package pins. */
export interface PinnedRuntime {
    network: string;
    metadata: Uint8Array;
}

/** Every pinned People runtime, one per network. */
export const PINNED_PEOPLE_RUNTIMES: PinnedRuntime[] = readdirSync(PINNED_METADATA)
    .filter((file) => file.endsWith("_individuality.scale"))
    .map((file) => ({
        network: file.slice(0, -"_individuality.scale".length),
        metadata: readPinnedMetadata(file.slice(0, -".scale".length)),
    }));

/**
 * The pinned People runtimes whose encoding pipeline declares `identifier`.
 * Throws when none does, because the SDK then has no runtime to sign it on.
 */
export function peopleRuntimesDeclaring(identifier: string): PinnedRuntime[] {
    const runtimes = PINNED_PEOPLE_RUNTIMES.filter(({ metadata }) =>
        readExtensionPipeline(metadata).extensions.some((slot) => slot.identifier === identifier),
    );
    if (runtimes.length === 0) throw new Error(`no pinned People runtime declares ${identifier}`);
    return runtimes;
}

/**
 * A frozen older People runtime, people-paseo 2004003. Its proof variants have
 * no RevisionIndex field, and it declares only extension pipeline version 0.
 */
export const OLDER_PEOPLE_RUNTIME = new Uint8Array(
    readFileSync(new URL("../fixtures/people-paseo-2004003.scale", import.meta.url)),
);

type V16Extrinsic = Extract<
    ReturnType<typeof metadata.dec>["metadata"],
    { tag: "v16" }
>["value"]["extrinsic"];

function rewriteExtrinsic(source: Uint8Array, edit: (extrinsic: V16Extrinsic) => void): Uint8Array {
    const decoded = metadata.dec(source);
    if (decoded.metadata.tag !== "v16") throw new Error("expected v16 metadata");
    edit(decoded.metadata.value.extrinsic);
    return metadata.enc(decoded);
}

/** `source` with `identifier` taken out of every extension pipeline. */
export function removeExtension(source: Uint8Array, identifier: string): Uint8Array {
    return rewriteExtrinsic(source, (extrinsic) => {
        const removed = extrinsic.signedExtensions.findIndex(
            (entry) => entry.identifier === identifier,
        );
        extrinsic.signedExtensionsByVersion = extrinsic.signedExtensionsByVersion.map(
            ([version, indices]) => [version, indices.filter((index) => index !== removed)],
        );
    });
}

/** `source` with its first extension pipeline also declared under `version`. */
export function copyPipeline(source: Uint8Array, version: number): Uint8Array {
    return rewriteExtrinsic(source, (extrinsic) => {
        const [, indices] = extrinsic.signedExtensionsByVersion[0]!;
        extrinsic.signedExtensionsByVersion = [
            ...extrinsic.signedExtensionsByVersion,
            [version, indices],
        ];
    });
}
