// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kebab, packageSlug } from "./lib/kebab.js";
import { firstSourceFile } from "./lib/reexports.js";
import { discoverPackages, type PackageRegistry } from "./lib/registry.js";
import {
  getOwnExportGroups,
  renderPackageOverview,
  sanitizePackageSummary,
  symbolKey,
  type SymbolPages,
} from "./lib/render-package.js";
import { renderMeta, type MetaEntry } from "./lib/write-meta.js";
import { Kind, type Declaration, type Project } from "./lib/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = resolve(__dirname, "..");
const PACKAGES_DIR = resolve(DOCS_ROOT, "..", "product-sdk", "packages");
const API_JSON = join(DOCS_ROOT, "generated/api.json");
const API_CONTENT = join(DOCS_ROOT, "content/api");

// The on-disk folder for a package, looked up from the workspace registry.
// Falls back to deriving the folder from the package name if a TypeDoc-emitted
// package isn't in the registry (shouldn't happen — guards a future scenario
// where TypeDoc surfaces a package that lacks a discoverable package.json).
function ownFolderFor(packageName: string, registry: PackageRegistry): string {
  const folder = registry.nameToFolder.get(packageName);
  if (folder) return folder;
  if (packageName === "@parity/product-sdk") return "sdk";
  return packageName.replace(/^@parity\/(product-sdk-)?/, "");
}

async function writeFileAtomic(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

// Sidebar label for a package entry in the root API `_meta.ts`.
// `@parity/product-sdk` → `product-sdk`, `@parity/product-sdk-foo` → `foo`,
// anything else (e.g. `@parity/result`) is left untouched.
function sidebarLabelFor(packageName: string): string {
  if (packageName === "@parity/product-sdk") return "product-sdk";
  const prefix = "@parity/product-sdk-";
  return packageName.startsWith(prefix) ? packageName.slice(prefix.length) : packageName;
}

function labelFor(item: Declaration): string {
  return item.kind === Kind.Function ? `${item.name}()` : item.name;
}

// One page per import path. `path` is the page's URL under /api: `sdk` for
// `@parity/product-sdk`, `sdk/profile` for `@parity/product-sdk/profile`.
interface ApiPage {
  decl: Declaration;
  folder: string;
  path: string;
}

function pageFor(decl: Declaration, registry: PackageRegistry): ApiPage {
  const [scope, base, ...subpath] = decl.name.split("/");
  const packageName = `${scope}/${base}`;
  const slug = packageSlug(packageName);
  return {
    decl,
    folder: ownFolderFor(packageName, registry),
    path: subpath.length > 0 ? `${slug}/${kebab(subpath.join("/"))}` : slug,
  };
}

// Build a page's sidebar: its sub-path pages, then symbols grouped by kind,
// each symbol linking to an anchor on the page so navigation stays within the
// single consolidated document.
function buildPageSidebar(
  page: ApiPage,
  subpages: ApiPage[],
  registry: PackageRegistry,
  documentedHere: (d: Declaration) => boolean,
): MetaEntry[] {
  const groups = getOwnExportGroups(page.decl, page.folder, registry, documentedHere);
  // "Overview" points back to the package page itself (without a fragment),
  // so clicking it takes the reader to the top of the consolidated page.
  // Without this entry, Nextra labels the index page by its frontmatter
  // title, which duplicates the parent folder label.
  const entries: MetaEntry[] = [{ key: "index", label: "Overview" }];
  const subpageKeys = new Set<string>();
  for (const subpage of subpages) {
    const key = subpage.path.slice(page.path.length + 1);
    subpageKeys.add(key);
    entries.push({ key, label: subpage.decl.name.slice(page.decl.name.length) });
  }
  const seenKeys = new Set<string>(["index"]);
  for (const group of groups) {
    for (const item of group.items) {
      const key = kebab(item.name);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      entries.push({
        // A sub-path page's folder owns its plain key.
        key: subpageKeys.has(key) ? `${key}-symbol` : key,
        value: { title: labelFor(item), href: `/api/${page.path}/#${key}` },
      });
    }
  }
  return entries;
}

// A package page documents all it exports. A sub-path page documents only what
// no earlier page does, and lists the rest as re-exports; a different symbol
// that shares a name with one documented earlier is its own.
function documentedOn(
  page: ApiPage,
  symbolPages: SymbolPages,
  registry: PackageRegistry,
): (d: Declaration) => boolean {
  if (!page.path.includes("/")) return () => true;
  return (d) => {
    const home = symbolPages.get(symbolKey(d, registry));
    return !home || home.path === page.path || home.source !== firstSourceFile(d);
  };
}

async function generatePage(
  page: ApiPage,
  subpages: ApiPage[],
  registry: PackageRegistry,
  symbolPages: SymbolPages,
): Promise<void> {
  const pageDir = join(API_CONTENT, page.path);
  const documentedHere = documentedOn(page, symbolPages, registry);
  const overview = renderPackageOverview(page.decl, page.folder, registry, symbolPages, documentedHere);
  await writeFileAtomic(join(pageDir, "index.mdx"), overview);
  const sidebar = buildPageSidebar(page, subpages, registry, documentedHere);
  await writeFileAtomic(join(pageDir, "_meta.ts"), renderMeta(sidebar));
}

function renderApiLandingPage(
  packages: { slug: string; name: string; summary: string }[],
): string {
  const sorted = packages.slice().sort((a, b) => {
    if (a.slug === "sdk") return -1;
    if (b.slug === "sdk") return 1;
    return a.slug.localeCompare(b.slug);
  });
  const lines = [
    "---",
    "generated: true",
    'title: "API Reference"',
    'description: "Reference documentation for every package in @parity/product-sdk."',
    "---",
    "",
    "# API Reference",
    "",
    "Reference documentation for every package in `@parity/product-sdk`. Start with the umbrella package for app-level primitives like `createApp`, or jump into a leaf package for focused functionality.",
    "",
    "| Package | Summary |",
    "| --- | --- |",
  ];
  for (const pkg of sorted) {
    const summary = (pkg.summary || "—").replace(/\s+/g, " ").replace(/\|/g, "\\|");
    lines.push(`| [\`${pkg.name}\`](/api/${pkg.slug}) | ${summary} |`);
  }
  lines.push("");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const project = JSON.parse(readFileSync(API_JSON, "utf8")) as Project;
  if (!project.children || project.children.length === 0) {
    throw new Error("No packages in TypeDoc JSON — did docs:extract run?");
  }

  // Discover the workspace package registry once. This drives folder ↔ name
  // resolution everywhere else, replacing what used to be a hardcoded list of
  // folder names.
  const registry = discoverPackages(PACKAGES_DIR);
  if (registry.folders.size === 0) {
    throw new Error(`No documentable packages discovered in ${PACKAGES_DIR}`);
  }

  // Nuke-and-repave the generated tree. Everything under content/api/ is
  // generator-owned so stale artifacts never drift across runs.
  if (existsSync(API_CONTENT)) rmSync(API_CONTENT, { recursive: true, force: true });

  // Package pages come first, so a symbol a sub-path shares with its package's
  // main entry stays documented on the package page.
  const allPages = project.children
    .map((decl) => pageFor(decl, registry))
    .sort((a, b) => Number(a.path.includes("/")) - Number(b.path.includes("/")));
  const symbolPages = new Map<string, { path: string; source: string }>();
  for (const page of allPages) {
    for (const group of getOwnExportGroups(page.decl, page.folder, registry)) {
      for (const item of group.items) {
        const key = symbolKey(item, registry);
        if (!symbolPages.has(key)) symbolPages.set(key, { path: page.path, source: firstSourceFile(item) });
      }
    }
  }
  // A sub-path with nothing of its own, such as one that only re-exports
  // another package, gets no page.
  const pages = allPages.filter(
    (page) =>
      !page.path.includes("/") ||
      getOwnExportGroups(page.decl, page.folder, registry, documentedOn(page, symbolPages, registry))
        .length > 0,
  );

  const packageInfos: { slug: string; name: string; summary: string }[] = [];
  for (const page of pages) {
    const subpages = pages.filter((p) => p.path.startsWith(`${page.path}/`));
    await generatePage(page, subpages, registry, symbolPages);
    if (page.path.includes("/")) continue;
    const rawSummary = (page.decl.comment?.summary ?? [])
      .map((p) => ("text" in p ? (p as { text: string }).text : ""))
      .join("");
    const cleaned = sanitizePackageSummary(rawSummary, page.decl.name);
    const firstLine = cleaned.split(/\r?\n/)[0]?.trim() ?? "";
    packageInfos.push({ slug: page.path, name: page.decl.name, summary: firstLine });
  }
  // Root api _meta.ts: landing page, umbrella pinned first, then leaves
  // alphabetically. Each package slug maps to its folder; Nextra expands the
  // folder in the sidebar to show the symbol anchors from the nested _meta.ts.
  // Labels drop the shared `@parity/product-sdk-` prefix so the sidebar shows
  // only the differentiating part (`individuality`, not
  // `@parity/product-sdk-individuality`). The full name stays in the page
  // heading and the landing-page table. Packages outside that prefix (e.g.
  // `@parity/result`) keep their full name so the sidebar isn't misleading.
  const sortedInfos = [...packageInfos].sort((a, b) => {
    if (a.slug === "sdk") return -1;
    if (b.slug === "sdk") return 1;
    return a.slug.localeCompare(b.slug);
  });
  const rootMeta: MetaEntry[] = [
    { key: "index", label: "Overview" },
    ...sortedInfos.map((pkg) => ({ key: pkg.slug, label: sidebarLabelFor(pkg.name) })),
  ];
  await writeFileAtomic(join(API_CONTENT, "_meta.ts"), renderMeta(rootMeta));
  await writeFileAtomic(
    join(API_CONTENT, "index.mdx"),
    renderApiLandingPage(packageInfos),
  );

  console.log(
    `Generated API reference for ${packageInfos.length} package(s) and ${pages.length - packageInfos.length} sub-path(s).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
