#!/usr/bin/env node
// Labels the issues a merged PR closes with the areas the PR changed.
//
//   node .github/scripts/issue-areas.mjs --pr NUMBER [--apply]
//   node .github/scripts/issue-areas.mjs --check
//
// Without --apply it only prints what it would add. It never removes a label.
// --check reads no PR: it fails when a package has no area in areas.yml, or
// areas.yml names a label that labels.yml doesn't define.

import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { githubApi, parse, prNumber, repository } from "./sync-labels.mjs";

const AREAS = new URL("../areas.yml", import.meta.url);
const LABELS = new URL("../labels.yml", import.meta.url);
const PACKAGES = new URL("../../product-sdk/packages/", import.meta.url);
// A PR across more areas than this is a repo-wide change, which says nothing
// about what its issue is about.
const MAX_AREAS = 3;

function matches({ packages = [], paths = [] }, file) {
    const name = file.match(/^product-sdk\/packages\/([^/]+)\//)?.[1];
    if (packages.includes(name)) return true;
    return paths.some((path) => {
        const body = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
        return new RegExp(`^${body}${path.endsWith("/") ? "" : "$"}`).test(file);
    });
}

/** The areas of the changed `files`, split into `main` and `fallback`. */
export function areasOf(files, { areas, fallback }) {
    const touched = (entries) =>
        entries.filter((entry) => files.some((file) => matches(entry, file))).map(({ name }) => name);
    const main = touched(areas);
    return {
        main: main.length > MAX_AREAS ? [] : main,
        fallback: main.length > 0 ? [] : touched(fallback),
    };
}

/** The labels to add to an issue that has `current`. */
export function toAdd({ main, fallback }, current) {
    // Whoever filed the issue may have set its area, which beats a fallback.
    const wanted = current.some((name) => name.startsWith("area:")) ? main : [...main, ...fallback];
    return wanted.filter((name) => !current.includes(name));
}

/** Everything wrong with areas.yml, as messages. */
export function check({ areas = [], fallback = [], ...unknown }, packages, labels) {
    const errors = Object.keys(unknown).map((section) => `there is no "${section}" section`);
    const entries = [...areas, ...fallback];
    if (areas.length === 0 || fallback.length === 0) errors.push("areas and fallback both need entries");
    const owners = new Map();
    for (const { name, packages: owned = [], paths = [], ...rest } of entries) {
        for (const field of Object.keys(rest)) errors.push(`"${name}" has an unknown field, ${field}`);
        if (!labels.includes(name)) errors.push(`"${name}" is not in labels.yml`);
        if (!Array.isArray(owned) || !Array.isArray(paths)) {
            errors.push(`"${name}" needs packages and paths to be lists`);
            continue;
        }
        for (const item of owned) {
            if (owners.has(item)) errors.push(`package ${item} is in both ${owners.get(item)} and ${name}`);
            owners.set(item, name);
        }
    }
    for (const item of packages) {
        if (!owners.has(item)) errors.push(`package ${item} has no area: add it to a packages list`);
    }
    return errors;
}

async function label(number, apply, config) {
    const repo = repository();
    const api = githubApi(repo);
    const [owner, name] = repo.split("/");
    const data = await api.graphql(
        `query($owner: String!, $name: String!, $number: Int!) {
            repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                    closingIssuesReferences(first: 50) {
                        nodes { number repository { nameWithOwner } labels(first: 100) { nodes { name } } }
                    }
                }
            }
        }`,
        { owner, name, number },
    );
    const issues = data.repository.pullRequest.closingIssuesReferences.nodes.filter(
        (issue) => issue.repository.nameWithOwner === repo,
    );
    if (issues.length === 0) {
        console.log(`#${number} closes no issue here`);
        return;
    }
    const files = await api.list(`pulls/${number}/files?per_page=100`);
    const areas = areasOf(
        files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean)),
        config,
    );
    for (const issue of issues) {
        const labels = toAdd(
            areas,
            issue.labels.nodes.map((node) => node.name),
        );
        console.log(`#${issue.number}: ${labels.length > 0 ? `add ${labels.join(", ")}` : "nothing to add"}`);
        if (apply && labels.length > 0) await api.write("POST", `issues/${issue.number}/labels`, { labels });
    }
}

async function main(args) {
    const { values } = parseArgs({
        args,
        options: {
            apply: { type: "boolean", default: false },
            check: { type: "boolean", default: false },
            pr: { type: "string" },
        },
    });
    const config = parse(readFileSync(AREAS, "utf8"), "areas.yml");
    if (!values.check) return label(prNumber(values.pr), values.apply, config);

    const packages = readdirSync(PACKAGES, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    const labels = parse(readFileSync(LABELS, "utf8")).labels.map(({ name }) => name);
    const errors = check(config, packages, labels);
    for (const error of errors) console.log(`::error file=.github/areas.yml::${error}`);
    if (errors.length > 0) process.exitCode = 1;
    else console.log(`All ${packages.length} packages have an area`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
    await main(process.argv.slice(2));
