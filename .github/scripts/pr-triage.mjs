#!/usr/bin/env node
// Sets a PR's `size:` and `status:` labels. labels.md says what they mean.
//
//   node .github/scripts/pr-triage.mjs --pr NUMBER [--apply]
//
// Without --apply it only prints the change. It works from the PR's current
// state, not from the event that started it, so any run can replace another.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { githubApi, prNumber, repository } from "./sync-labels.mjs";

const SIZES = [
    ["size:XS", 50],
    ["size:S", 200],
    ["size:M", 500],
    ["size:L", 1000],
    ["size:XL", 2000],
    ["size:XXL", Number.POSITIVE_INFINITY],
];
const REVIEW = "status:waiting-on-review";
const AUTHOR = "status:waiting-on-author";
const READY = "status:ready-to-merge";
const BLOCKED = "status:blocked";
// Written by a tool, so nobody reads them line by line.
const GENERATED = [
    /(^|\/)pnpm-lock\.yaml$/,
    /(^|\/)CHANGELOG\.md$/,
    /^product-sdk\/bundle-size\.json$/,
    /^product-sdk\/packages\/descriptors\/\.(papi|trinity)\//,
    /^product-sdk\/packages\/descriptors\/chains\/[^/]+\/(\.papi|generated)\//,
];
// Only version bumps and changelogs that were reviewed with their changesets.
const VERSION_PACKAGES = "changeset-release/main";

export function sizeOf(files) {
    const lines = files
        .filter((file) => !GENERATED.some((pattern) => pattern.test(file.filename)))
        .reduce((sum, file) => sum + file.additions + file.deletions, 0);
    return SIZES.find(([, limit]) => lines < limit)[0];
}

/** `reviewDecision` is null when the base branch requires no review, as in a stacked PR. */
export function statusOf({ isDraft, reviewDecision, latestOpinionatedReviews }) {
    if (isDraft) return undefined;
    const states = latestOpinionatedReviews.nodes.map((review) => review.state);
    const decision =
        reviewDecision ?? ["CHANGES_REQUESTED", "APPROVED"].find((state) => states.includes(state));
    if (decision === "APPROVED") return READY;
    return decision === "CHANGES_REQUESTED" ? AUTHOR : REVIEW;
}

/** The labels to add and remove so `pull` carries its size and status. */
export function changes(pull, files) {
    const current = pull.labels.nodes.map((label) => label.name);
    const size = pull.headRefName === VERSION_PACKAGES ? undefined : sizeOf(files);
    const wanted = [size];
    const managed = SIZES.map(([name]) => name);
    // Whoever set `blocked` owns the status until they clear it.
    if (!current.includes(BLOCKED)) {
        wanted.push(statusOf(pull));
        managed.push(REVIEW, AUTHOR, READY);
    }
    return {
        add: wanted.filter((name) => name && !current.includes(name)),
        remove: current.filter((name) => managed.includes(name) && !wanted.includes(name)),
    };
}

async function main(args) {
    const { values } = parseArgs({
        args,
        options: { apply: { type: "boolean", default: false }, pr: { type: "string" } },
    });
    const number = prNumber(values.pr);
    const repo = repository();
    const api = githubApi(repo);
    const [owner, name] = repo.split("/");
    const data = await api.graphql(
        `query($owner: String!, $name: String!, $number: Int!) {
            repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                    isDraft
                    headRefName
                    reviewDecision
                    latestOpinionatedReviews(first: 100) { nodes { state } }
                    labels(first: 100) { nodes { name } }
                }
            }
        }`,
        { owner, name, number },
    );
    const { add, remove } = changes(
        data.repository.pullRequest,
        await api.list(`pulls/${number}/files?per_page=100`),
    );
    console.log(`#${number}: add ${add.join(", ") || "nothing"}; remove ${remove.join(", ") || "nothing"}`);
    if (!values.apply) return;
    for (const label of remove) {
        try {
            await api.write("DELETE", `issues/${number}/labels/${encodeURIComponent(label)}`);
        } catch (error) {
            // Someone else took it off since the query.
            if (!/HTTP 404/.test(error.stderr ?? "")) throw error;
        }
    }
    if (add.length > 0) await api.write("POST", `issues/${number}/labels`, { labels: add });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
    await main(process.argv.slice(2));
