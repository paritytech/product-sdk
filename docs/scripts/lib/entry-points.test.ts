// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { entryPointsFor } from "./entry-points.js";

function fixturePackage(exports: Record<string, unknown> | string, sourceFiles: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "entry-points-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@parity/fixture", exports }));
  for (const file of sourceFiles) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "export {};\n");
  }
  return dir;
}

const built = (types: string) => ({ types, import: types.replace(/\.d\.ts$/, ".js") });

test("every public sub-path is documented from the source file it is built from", () => {
  const dir = fixturePackage(
    {
      ".": built("./dist/index.d.ts"),
      "./profile": built("./dist/profile/index.d.ts"),
      "./codegen": built("./dist/codegen.d.ts"),
      "./package.json": "./package.json",
    },
    ["src/index.ts", "src/profile/index.ts", "src/codegen.ts"],
  );

  assert.deepEqual(entryPointsFor(dir), [
    { subpath: ".", file: join(dir, "src/index.ts") },
    { subpath: "./profile", file: join(dir, "src/profile/index.ts") },
    { subpath: "./codegen", file: join(dir, "src/codegen.ts") },
  ]);
});

test("a sub-path bundled into a folder index is found from its single source file", () => {
  const dir = fixturePackage(
    { ".": built("./dist/index.d.ts"), "./testing": built("./dist/testing/index.d.ts") },
    ["src/index.ts", "src/testing.ts"],
  );

  assert.deepEqual(entryPointsFor(dir), [
    { subpath: ".", file: join(dir, "src/index.ts") },
    { subpath: "./testing", file: join(dir, "src/testing.ts") },
  ]);
});

test("a package whose exports name no usable main entry is still documented from src/index.ts", () => {
  const withoutExports = fixturePackage({}, ["src/index.ts"]);
  const withStringExports = fixturePackage("./dist/index.js", ["src/index.ts"]);
  const withOnlySubpath = fixturePackage({ "./ui": built("./dist/ui/index.d.ts") }, [
    "src/index.ts",
    "src/ui/index.ts",
  ]);

  assert.deepEqual(entryPointsFor(withoutExports), [
    { subpath: ".", file: join(withoutExports, "src/index.ts") },
  ]);
  assert.deepEqual(entryPointsFor(withStringExports), [
    { subpath: ".", file: join(withStringExports, "src/index.ts") },
  ]);
  assert.deepEqual(entryPointsFor(withOnlySubpath), [
    { subpath: ".", file: join(withOnlySubpath, "src/index.ts") },
    { subpath: "./ui", file: join(withOnlySubpath, "src/ui/index.ts") },
  ]);
});

test("a sub-path the package blocks with null is left out", () => {
  const dir = fixturePackage({ ".": built("./dist/index.d.ts"), "./internal": null }, ["src/index.ts"]);

  assert.deepEqual(entryPointsFor(dir), [{ subpath: ".", file: join(dir, "src/index.ts") }]);
});

test("a sub-path with no source under src, such as generated chain descriptors, is left out", () => {
  const dir = fixturePackage(
    {
      ".": built("./dist/index.d.ts"),
      "./paseo-asset-hub": built("./chains/paseo-asset-hub/generated/dist/index.d.ts"),
    },
    ["src/index.ts"],
  );

  assert.deepEqual(entryPointsFor(dir), [{ subpath: ".", file: join(dir, "src/index.ts") }]);
});
