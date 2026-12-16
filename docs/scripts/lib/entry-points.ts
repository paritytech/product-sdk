// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface EntryPoint {
  /** The key in the package's `exports` map: `"."` or a sub-path such as `"./profile"`. */
  subpath: string;
  file: string;
}

type ExportTarget = string | null | { types?: string };

// Reads the public entry points from the `exports` map, so a sub-path a package
// adds is documented without touching the docs. The source is found from the
// built declaration path: `./dist/profile/index.d.ts` comes from
// `src/profile/index.ts`, or from `src/profile.ts` when the bundler names it so.
// The main entry falls back to `src/index.ts`, which every documented package has.
export function entryPointsFor(packageDir: string): EntryPoint[] {
  const { exports } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    exports?: Record<string, ExportTarget> | string;
  };
  const exportMap = typeof exports === "object" && exports !== null ? exports : {};
  const entryPoints = Object.entries(exportMap).flatMap(([subpath, target]) => {
    const types = typeof target === "string" ? target : target?.types;
    const built = types?.match(/^\.\/dist\/(.+)\.d\.ts$/)?.[1];
    if (!built) return [];
    const file = [built, built.replace(/\/index$/, "")]
      .map((stem) => join(packageDir, "src", `${stem}.ts`))
      .find(existsSync);
    return file ? [{ subpath, file }] : [];
  });
  if (entryPoints.some((entry) => entry.subpath === ".")) return entryPoints;
  return [{ subpath: ".", file: join(packageDir, "src", "index.ts") }, ...entryPoints];
}
