// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts", "src/testing.ts", "src/tx-creator.ts"],
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2022",
    treeshake: true,
    define: {
        "import.meta.vitest": "undefined",
    },
    // `@parity/truapi` is a hard runtime dependency, kept external so it's
    // imported at runtime rather than inlined into the host bundle.
    external: ["@parity/truapi"],
    // The stack values are inlined, so the host does not depend on the
    // descriptors package at run time.
    noExternal: ["@parity/product-sdk-descriptors"],
});
