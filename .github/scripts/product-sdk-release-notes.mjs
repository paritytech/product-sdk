#!/usr/bin/env node
// Prints the GitHub release notes for the workspace release tagged at a commit:
// each package's new CHANGELOG entries, every changeset once with its PR, and
// the versions the release published. Run from the repo root:
//   node .github/scripts/product-sdk-release-notes.mjs <sha> <repository>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [sha, repository] = process.argv.slice(2);
if (!sha || !repository) {
    console.error("usage: product-sdk-release-notes.mjs <sha> <owner/repo>");
    process.exit(2);
}

const UMBRELLA = "@parity/product-sdk";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

// The release tags one `<name>@<version>` per published package.
const released = git("tag", "--points-at", sha)
    .split("\n")
    .map((tag) => /^(@parity\/[^@]+)@(\d+\.\d+\.\d+)$/.exec(tag))
    .filter(Boolean)
    .map(([, name, version]) => ({ name, version }));
const umbrella = released.find((pkg) => pkg.name === UMBRELLA);
if (!umbrella) {
    console.error(`${sha} has no ${UMBRELLA} tag`);
    process.exit(1);
}

// Package name to its CHANGELOG, from the workspace's package.json files.
const changelogs = new Map();
for (const file of git("ls-files", "product-sdk/packages/*/package.json").split("\n")) {
    const { name } = JSON.parse(readFileSync(file, "utf8"));
    changelogs.set(name, file.replace(/package\.json$/, "CHANGELOG.md"));
}

/** The `- <hash>: …` entries under `## <version>`, without dependency bumps. */
function entries(name, version) {
    const path = changelogs.get(name);
    if (!path) return [];
    const lines = readFileSync(path, "utf8").split("\n");
    const start = lines.indexOf(`## ${version}`);
    if (start === -1) return [];
    const found = [];
    let current = null;
    for (const line of lines.slice(start + 1)) {
        if (line.startsWith("## ")) break;
        const head = /^- ([0-9a-f]{7,40}): (.*)$/.exec(line);
        if (head) {
            current = { hash: head[1], lines: [head[2]] };
            found.push(current);
        } else if (line.startsWith("- ") || line.startsWith("### ")) {
            current = null;
        } else if (current) {
            current.lines.push(line);
        }
    }
    return found.map(({ hash, lines }) => ({ hash, text: lines.join("\n").trimEnd() }));
}

/** A link to the PR the changeset's commit merged, or to the commit. */
function source(hash) {
    let subject = "";
    try {
        subject = git("log", "-1", "--format=%s", hash);
    } catch {}
    const pr = /\(#(\d+)\)$/.exec(subject)?.[1];
    return pr
        ? `[#${pr}](https://github.com/${repository}/pull/${pr})`
        : `[${hash}](https://github.com/${repository}/commit/${hash})`;
}

// The umbrella repeats every constituent's minor change, so it goes last and
// shows only what no constituent already did.
const order = [
    ...released.filter((pkg) => pkg.name !== UMBRELLA).sort((a, b) => a.name.localeCompare(b.name)),
    umbrella,
];
// Changesets added in one commit share its hash, so an entry is its hash and text.
const seen = new Set();
const sections = [];
for (const { name, version } of order) {
    const fresh = entries(name, version).filter(({ hash, text }) => !seen.has(`${hash}\n${text}`));
    if (fresh.length === 0) continue;
    for (const { hash, text } of fresh) seen.add(`${hash}\n${text}`);
    const body = fresh.map(({ hash, text }) => `- ${source(hash)}: ${text}`).join("\n");
    sections.push(`**\`${name}\` ${version}**\n\n${body}`);
}

const date = git("log", "-1", "--format=%cs", sha);
const table = [UMBRELLA, ...order.filter((pkg) => pkg.name !== UMBRELLA).map((pkg) => pkg.name)]
    .map((name) => `| \`${name}\` | ${released.find((pkg) => pkg.name === name).version} |`)
    .join("\n");

process.stdout.write(
    [
        `\`${UMBRELLA}\` ${umbrella.version} (workspace release, ${date})`,
        "### Changes",
        sections.length ? sections.join("\n\n") : "Dependency updates only.",
        "### Versions in this release",
        `| Package | Version |\n| --- | --- |\n${table}`,
    ].join("\n\n") + "\n",
);
