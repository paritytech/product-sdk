// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test harness for metadata: the People runtimes the descriptors package pins,
 * and a frozen older one.
 *
 * Imported only from in-source test blocks, so it is not in any published entry.
 */
import { readFileSync } from "node:fs";
import { ENVIRONMENTS } from "@parity/product-sdk-descriptors/stacks";
import { decAnyMetadata, metadata, unifyMetadata } from "@polkadot-api/substrate-bindings";

const DESCRIPTOR_METADATA_DIRECTORY = new URL("../../descriptors/.papi/metadata/", import.meta.url);

interface DescriptorRuntime {
    network: string;
    metadata: Uint8Array;
}

/** The pinned People runtime of every environment the SDK supports. */
export const DESCRIPTOR_PEOPLE_RUNTIMES: DescriptorRuntime[] = ENVIRONMENTS.map((network) => ({
    network,
    metadata: new Uint8Array(
        readFileSync(new URL(`${network}_individuality.scale`, DESCRIPTOR_METADATA_DIRECTORY)),
    ),
}));

/**
 * The pinned People runtimes whose metadata declares `identifier` in any
 * pipeline version. A runtime that declares it only below its highest version
 * stays in, so the tests on it fail. Throws when the pinned runtimes do not
 * declare it, because the SDK then does not have a runtime to sign it on.
 */
export function findPeopleRuntimesDeclaring(identifier: string): DescriptorRuntime[] {
    const runtimes = DESCRIPTOR_PEOPLE_RUNTIMES.filter(({ metadata }) =>
        Object.values(unifyMetadata(decAnyMetadata(metadata)).extrinsic.extensionsByVersion).some(
            (pipeline) => pipeline.some((entry) => entry.identifier === identifier),
        ),
    );
    if (runtimes.length === 0)
        throw new Error(`the pinned People runtimes do not declare ${identifier}`);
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
    const runtimeMetadata = metadata.dec(source);
    if (runtimeMetadata.metadata.tag !== "v16") throw new Error("expected v16 metadata");
    edit(runtimeMetadata.metadata.value.extrinsic);
    return metadata.enc(runtimeMetadata);
}

export function removeExtension(source: Uint8Array, identifier: string): Uint8Array {
    return rewriteExtrinsic(source, (extrinsic) => {
        const removalIndex = extrinsic.signedExtensions.findIndex(
            (entry) => entry.identifier === identifier,
        );
        extrinsic.signedExtensionsByVersion = extrinsic.signedExtensionsByVersion.map(
            ([version, indices]) => [version, indices.filter((index) => index !== removalIndex)],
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
