// Prints {"added": n, "removed": n, "changed": n}: the storage items, calls,
// events, errors, constants, view functions and runtime API methods that `after`
// adds, removes or changes against `before`, by polkadot-api's own checksums.
// Usage: node compare-metadata.mjs <before.scale> <after.scale>
import { readFileSync } from "node:fs";
import { getChecksumBuilder, getLookupFn } from "@polkadot-api/metadata-builders";
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings";

function readApi(path) {
    const metadata = unifyMetadata(decAnyMetadata(readFileSync(path)));
    const lookup = getLookupFn(metadata);
    const checksums = getChecksumBuilder(lookup);
    // A pallet whose call, event or error enum has no variants resolves to `void`.
    const variantNames = (type) => {
        const entry = type === undefined ? undefined : lookup(type);
        return entry?.type === "enum" ? Object.keys(entry.value) : [];
    };
    const api = new Map();
    for (const pallet of metadata.pallets) {
        // The modifier decides whether a query returns `T` or `T | undefined`,
        // and the checksum covers only the key and value types.
        for (const { name, modifier } of pallet.storage?.items ?? []) {
            api.set(
                `storage ${pallet.name}.${name}`,
                `${checksums.buildStorage(pallet.name, name)}:${modifier}`,
            );
        }
        for (const name of variantNames(pallet.calls?.type)) {
            api.set(`call ${pallet.name}.${name}`, checksums.buildCall(pallet.name, name));
        }
        for (const name of variantNames(pallet.events?.type)) {
            api.set(`event ${pallet.name}.${name}`, checksums.buildEvent(pallet.name, name));
        }
        for (const name of variantNames(pallet.errors?.type)) {
            api.set(`error ${pallet.name}.${name}`, checksums.buildError(pallet.name, name));
        }
        for (const { name } of pallet.constants) {
            api.set(`constant ${pallet.name}.${name}`, checksums.buildConstant(pallet.name, name));
        }
        for (const { name } of pallet.viewFns ?? []) {
            api.set(
                `view function ${pallet.name}.${name}`,
                checksums.buildViewFns(pallet.name, name),
            );
        }
    }
    for (const runtimeApi of metadata.apis) {
        for (const { name } of runtimeApi.methods) {
            api.set(
                `runtime API ${runtimeApi.name}.${name}`,
                checksums.buildRuntimeCall(runtimeApi.name, name),
            );
        }
    }
    return api;
}

const [before, after] = process.argv.slice(2, 4).map(readApi);
const difference = { added: 0, removed: 0, changed: 0 };
for (const [item, checksum] of after) {
    if (!before.has(item)) difference.added++;
    else if (before.get(item) !== checksum) difference.changed++;
}
for (const item of before.keys()) {
    if (!after.has(item)) difference.removed++;
}
console.log(JSON.stringify(difference));
