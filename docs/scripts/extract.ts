// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Pre-extract step for `docs:extract`.
//
// Discovers documentable packages via the workspace registry and runs TypeDoc's
// `packages` strategy once for every entry point a package's `exports` map
// publishes, naming each result by its import path (`@parity/product-sdk/profile`),
// then merges them into `generated/api.json`. One run per entry point keeps every
// page whole: within a single run TypeDoc gives a symbol exported from two entry
// points to only one of them, and not always the package's main one.
//
// This lets adding/renaming/removing a package or a sub-path "just work" — the
// registry picks up any folder under `packages/` that contains `package.json` +
// a `src/index.ts`. Tooling-only packages without `src/index.ts` (e.g.
// `descriptors`) are skipped automatically.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { entryPointsFor } from "./lib/entry-points.js";
import { discoverPackages } from "./lib/registry.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = resolve(__dirname, "..");
const REPO_ROOT = resolve(DOCS_ROOT, "..");
const PACKAGES_DIR = resolve(REPO_ROOT, "product-sdk", "packages");
const BASE_CONFIG_PATH = resolve(DOCS_ROOT, "typedoc.json");
const PER_PACKAGE_DIR = resolve(DOCS_ROOT, "generated/packages");
const API_JSON = resolve(DOCS_ROOT, "generated/api.json");

function typedoc(args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn("typedoc", args, {
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    child.on("close", (code) =>
      code === 0 ? done() : fail(new Error(`typedoc exited with ${code}: ${args.join(" ")}`)),
    );
  });
}

const registry = discoverPackages(PACKAGES_DIR);
if (registry.folders.size === 0) {
  console.error(`No documentable packages discovered in ${PACKAGES_DIR}`);
  process.exit(1);
}

async function runInParallel(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) await task();
  };
  await Promise.all(Array.from({ length: limit }, worker));
}

const baseConfig = JSON.parse(readFileSync(BASE_CONFIG_PATH, "utf8")) as Record<string, unknown>;
rmSync(PER_PACKAGE_DIR, { recursive: true, force: true });
mkdirSync(join(PER_PACKAGE_DIR, "config"), { recursive: true });
const runs = [...registry.folders].sort().flatMap((folder) => {
  const packageDir = join(PACKAGES_DIR, folder);
  const packageName = registry.folderToName.get(folder)!;
  return entryPointsFor(packageDir).map(({ subpath, file }) => async () => {
    const name = packageName + subpath.slice(1);
    const fileName = `${name.replace(/^@parity\//, "").replace(/\//g, "--")}.json`;
    const configPath = join(PER_PACKAGE_DIR, "config", fileName);
    const jsonPath = join(PER_PACKAGE_DIR, fileName);
    const config = {
      ...baseConfig,
      entryPoints: [packageDir],
      packageOptions: {
        entryPoints: [file],
        // Source paths must name the package folder, which reexports.ts reads to
        // attribute a symbol; a run over few files would make them relative to src/.
        displayBasePath: REPO_ROOT,
        // A sub-path's types often live in its package's main entry, so only the
        // main entry is checked for types it leaves undocumented.
        validation: { notExported: subpath === "." },
      },
      json: jsonPath,
      // Links into other packages only resolve once merged; the merge run checks them.
      validation: { invalidLink: false },
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    console.log(`docs:extract — ${name}`);
    await typedoc(["--options", configPath]);
    // TypeDoc names the result after the package; the merge step names each part by it.
    const project = JSON.parse(readFileSync(jsonPath, "utf8")) as { name: string };
    writeFileSync(jsonPath, JSON.stringify({ ...project, name }), "utf8");
  });
});
// Capped because every run holds a whole TypeScript program in memory.
await runInParallel(runs, Math.min(4, availableParallelism()));
await typedoc([
  "--entryPointStrategy", "merge",
  "--entryPoints", join(PER_PACKAGE_DIR, "*.json"),
  "--json", API_JSON,
  "--validation.notExported", "false",
  "--logLevel", "Warn",
]);
