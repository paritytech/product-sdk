#!/usr/bin/env node
// Makes the repository's labels match .github/labels.yml.
//
//   node .github/scripts/sync-labels.mjs [--apply] [--repo OWNER/NAME]
//
// Without --apply it only prints the plan. It reads and writes through the `gh`
// CLI, so GH_TOKEN or a logged-in `gh` decides what it may do.
//
// A label is renamed rather than recreated when one of its `previously` names
// exists, because a rename keeps it on every issue and PR that carries it. When
// the new name exists too, the old label is merged into it. Labels the file
// doesn't mention are reported and left alone.
//
// Each step can be repeated, so a run that was cut short can be run again.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const CONFIG = new URL("../labels.yml", import.meta.url);
const TARGETS = ["prs", "issues", "both"];
const LABEL_FIELDS = ["name", "color", "description", "target", "addedBy", "previously"];
const RETIRED_FIELDS = ["name", "reason"];
// GitHub's secondary rate limit allows about 80 writes a minute.
const WRITE_PAUSE_MS = 1000;
const RATE_LIMIT_RETRIES = 5;

/**
 * Reads the part of YAML that labels.yml and areas.yml use, so the scripts need
 * no dependency: top-level lists of flat entries, whose values are bare words,
 * double-quoted strings or `[a, b]` lists. Any other line is an error.
 */
export function parse(text, file = "labels.yml") {
    const data = {};
    let section;
    let entry;
    const scalar = (raw) => (raw.startsWith('"') ? JSON.parse(raw) : raw);
    for (const [index, line] of text.split("\n").entries()) {
        if (/^\s*(#.*)?$/.test(line)) continue;
        const heading = line.match(/^(\w+):$/);
        const field = line.match(
            /^( {2}- | {4})(\w+): ("(?:[^"\\]|\\.)*"|\[[\w ,.:/*-]*\]|\w[\w ,.-]*)$/,
        );
        if (heading) {
            if (heading[1] in data) throw new Error(`${file}:${index + 1}: ${heading[1]} is set twice`);
            section = data[heading[1]] = [];
            entry = undefined;
        } else if (field && section && (field[1] === "  - " || entry)) {
            if (field[1] === "  - ") section.push((entry = {}));
            const [, , key, raw] = field;
            if (key in entry) throw new Error(`${file}:${index + 1}: ${key} is set twice`);
            entry[key] = raw.startsWith("[")
                ? raw
                      .slice(1, -1)
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean)
                : scalar(raw.trim());
        } else {
            throw new Error(`${file}:${index + 1}: can't read "${line}"`);
        }
    }
    return data;
}

/** Everything wrong with the parsed file, as messages. */
export function validate({ labels = [], retired = [], ...unknown }) {
    const errors = Object.keys(unknown).map((section) => `there is no "${section}" section`);
    const checkFields = (entry, fields) => {
        for (const [key, value] of Object.entries(entry)) {
            if (!fields.includes(key)) errors.push(`"${entry.name}" has an unknown field, ${key}`);
            else if (Array.isArray(value) !== (key === "previously"))
                errors.push(`"${entry.name}" needs ${key} to be ${key === "previously" ? "a list" : "text"}`);
        }
    };
    const seen = new Map();
    const claim = (name, where) => {
        const key = String(name).toLowerCase();
        if (!name) errors.push(`${where} has no name`);
        else if (seen.has(key)) errors.push(`"${name}" appears as ${seen.get(key)} and as ${where}`);
        seen.set(key, where);
    };
    if (labels.length === 0) errors.push("no labels are defined");
    for (const label of labels) {
        const { name, color, description, target, addedBy, previously = [] } = label;
        checkFields(label, LABEL_FIELDS);
        claim(name, "a label");
        if (!/^[0-9a-f]{6}$/.test(color)) errors.push(`"${name}" needs a six digit lowercase hex color`);
        if (!description) errors.push(`"${name}" needs a description`);
        else if (description.length > 100) errors.push(`"${name}" has a description over GitHub's 100 characters`);
        if (!TARGETS.includes(target)) errors.push(`"${name}" needs a target of prs, issues or both`);
        if (!addedBy) errors.push(`"${name}" needs an addedBy`);
        for (const old of [previously].flat()) claim(old, `a previous name of "${name}"`);
    }
    for (const entry of retired) {
        const { name, reason } = entry;
        checkFields(entry, RETIRED_FIELDS);
        claim(name, "a retired label");
        if (!reason) errors.push(`"${name}" is retired without a reason`);
    }
    return errors;
}

/** The steps from the `existing` labels to the file, in the order they must run. */
export function plan({ labels, retired = [] }, existing) {
    const steps = [];
    const remaining = new Map(existing.map((label) => [label.name.toLowerCase(), label]));
    const take = (name) => {
        const label = remaining.get(name.toLowerCase());
        remaining.delete(name.toLowerCase());
        return label;
    };
    for (const { name, color, description, previously = [] } of labels) {
        const current = take(name);
        const olds = previously.map(take).filter(Boolean);
        if (current) {
            const same =
                current.name === name &&
                current.color.toLowerCase() === color &&
                (current.description ?? "") === description;
            if (!same) steps.push({ kind: "update", from: current.name, name, color, description });
        } else if (olds.length > 0) {
            steps.push({ kind: "rename", from: olds.shift().name, name, color, description });
        } else {
            steps.push({ kind: "create", name, color, description });
        }
        for (const old of olds) steps.push({ kind: "merge", from: old.name, name });
    }
    for (const { name, reason } of retired) {
        const label = take(name);
        if (label) steps.push({ kind: "delete", name: label.name, reason });
    }
    for (const { name } of remaining.values()) steps.push({ kind: "unmanaged", name });
    return steps;
}

export function describe(step) {
    switch (step.kind) {
        case "create":
            return `create \`${step.name}\``;
        case "rename":
            return `rename \`${step.from}\` to \`${step.name}\`, keeping it wherever it is applied`;
        case "update":
            return `update \`${step.name}\`'s name, color or description`;
        case "merge":
            return `move everything labelled \`${step.from}\` to \`${step.name}\`, then delete \`${step.from}\``;
        case "delete":
            return `delete \`${step.name}\`: ${step.reason}`;
        default:
            return `leave \`${step.name}\`: not in labels.yml`;
    }
}

/** Runs one step. `api` is `{ list(path), write(method, path, body) }`. */
export async function apply(step, api) {
    const path = (name) => `labels/${encodeURIComponent(name)}`;
    const { kind, from, name, color, description } = step;
    if (kind === "create") {
        await api.write("POST", "labels", { name, color, description });
    } else if (kind === "rename" || kind === "update") {
        await api.write("PATCH", path(from), { new_name: name, color, description });
    } else if (kind === "merge") {
        const items = await api.list(`issues?state=all&per_page=100&labels=${encodeURIComponent(from)}`);
        for (const item of items) {
            if (item.labels.some((label) => label.name.toLowerCase() === name.toLowerCase())) continue;
            await api.write("POST", `issues/${item.number}/labels`, { labels: [name] });
        }
        await api.write("DELETE", path(from));
    } else if (kind === "delete") {
        await api.write("DELETE", path(name));
    }
}

/** The repository to work on, as OWNER/NAME. */
export function repository(flag) {
    const repo = flag ?? process.env.GITHUB_REPOSITORY ?? "paritytech/product-sdk";
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`--repo must be OWNER/NAME, got "${repo}"`);
    return repo;
}

/** The value of a `--pr` flag. */
export function prNumber(flag) {
    if (!/^[1-9]\d*$/.test(flag ?? "")) throw new Error(`--pr must be a PR number, got "${flag}"`);
    return Number(flag);
}

export function githubApi(repo) {
    const gh = (args, input) =>
        execFileSync("gh", ["api", ...args], {
            encoding: "utf8",
            input,
            maxBuffer: 64 * 1024 * 1024,
            stdio: ["pipe", "pipe", "pipe"],
        });
    return {
        list: async (path) => JSON.parse(gh(["--paginate", "--slurp", `repos/${repo}/${path}`])).flat(),
        graphql: async (query, variables) =>
            JSON.parse(gh(["graphql", "--input", "-"], JSON.stringify({ query, variables }))).data,
        write: async (method, path, body) => {
            const args = ["-X", method, `repos/${repo}/${path}`];
            if (body) args.push("--input", "-");
            for (let attempt = 1; ; attempt++) {
                try {
                    gh(args, body && JSON.stringify(body));
                    await sleep(WRITE_PAUSE_MS);
                    return;
                } catch (error) {
                    const limited = /rate limit|HTTP 429/i.test(error.stderr ?? "");
                    if (!limited || attempt > RATE_LIMIT_RETRIES) throw error;
                    console.error(`Rate limited, retrying in ${attempt} min`);
                    await sleep(attempt * 60_000);
                }
            }
        },
    };
}

async function main(args) {
    const { values } = parseArgs({
        args,
        options: { apply: { type: "boolean", default: false }, repo: { type: "string" } },
    });
    const repo = repository(values.repo);

    const data = parse(readFileSync(CONFIG, "utf8"));
    const errors = validate(data);
    if (errors.length > 0) {
        for (const error of errors) console.log(`::error file=.github/labels.yml::${error}`);
        process.exitCode = 1;
        return;
    }

    const api = githubApi(repo);
    const steps = plan(data, await api.list("labels?per_page=100"));
    const changes = steps.filter((step) => step.kind !== "unmanaged");
    const report = [
        `### Labels: ${changes.length} change${changes.length === 1 ? "" : "s"}`,
        "",
        ...(steps.length > 0 ? steps.map((step) => `- ${describe(step)}`) : ["- nothing to do"]),
    ].join("\n");
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);

    if (!values.apply) return;
    for (const step of changes) {
        await apply(step, api);
        console.log(`done: ${describe(step)}`);
    }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
    await main(process.argv.slice(2));
