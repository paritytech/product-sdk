// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test harness for metadata: runtimes with chosen transaction-extension
 * pipelines, built from a frozen People runtime, so a test does not depend on
 * the pipelines a live network declares.
 *
 * Imported only from in-source test blocks: it ships in the published `src`,
 * but `dist` does not contain it.
 */
import { readFileSync } from "node:fs";
import { decAnyMetadata, metadata, unifyMetadata } from "@polkadot-api/substrate-bindings";

/** The frozen People runtime people-paseo 2004003, kept by the individuality package. */
const FIXTURE_RUNTIME = new Uint8Array(
    readFileSync(
        new URL("../../individuality/fixtures/people-paseo-2004003.scale", import.meta.url),
    ),
);

/** The extensions a plain account transaction carries, in the order the runtime encodes them. */
export const PLAIN_EXTENSIONS = [
    "AuthorizeCall",
    "CheckNonZeroSender",
    "CheckSpecVersion",
    "CheckTxVersion",
    "CheckGenesis",
    "CheckMortality",
    "CheckNonce",
    "CheckWeight",
    "ChargeAssetTxPayment",
    "CheckMetadataHash",
    "StorageWeightReclaim",
] as const;

/** Every extension the frozen runtime declares, in its encoding order. */
export const FIXTURE_EXTENSIONS = unifyMetadata(
    decAnyMetadata(FIXTURE_RUNTIME),
).extrinsic.extensionsByVersion[0]!.map(({ identifier }) => identifier);

/**
 * The frozen runtime with its pipelines replaced: version `v` declares
 * `pipelines[v]`, in that order. Throws for an extension it does not have.
 */
export function buildRuntimeWithPipelines(
    pipelines: Record<number, readonly string[]>,
): Uint8Array {
    const runtimeMetadata = metadata.dec(FIXTURE_RUNTIME);
    if (runtimeMetadata.metadata.tag !== "v16") throw new Error("expected v16 metadata");
    const extrinsic = runtimeMetadata.metadata.value.extrinsic;
    const indexOf = (identifier: string) => {
        const index = extrinsic.signedExtensions.findIndex(
            (entry) => entry.identifier === identifier,
        );
        if (index === -1)
            throw new Error(`the frozen runtime does not declare the ${identifier} extension`);
        return index;
    };
    extrinsic.signedExtensionsByVersion = Object.entries(pipelines).map(
        ([version, identifiers]) => [Number(version), identifiers.map(indexOf)],
    );
    return metadata.enc(runtimeMetadata);
}
