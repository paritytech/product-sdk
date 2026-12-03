// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: true,
    treeshake: true,
    target: "es2022",
    // The signed stacks are inlined, so the terminal does not depend on the
    // descriptors package at run time.
    noExternal: ["@parity/product-sdk-descriptors"],
    define: {
        "import.meta.vitest": "undefined",
    },
});
