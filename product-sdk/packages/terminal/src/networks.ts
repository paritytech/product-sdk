// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network a terminal pairs and signs over: a signed Trinity stack, whose
 * People (pairing and the statement store), Bulletin (preimages) and Asset Hub
 * (dotNS identity) chains the core uses. Presets are the known stacks, by the
 * names `trinity-stack known` and `truapi-host-cli`'s `--network` use, so the
 * CLI signing host pairs with a terminal on the same stack.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { STACK_NAMES } from "@parity/product-sdk-descriptors/stacks";
import { stacks } from "@parity/product-sdk-descriptors/stacks/signed";
import { createLogger } from "@parity/product-sdk-logger";
import {
    accept,
    decodeLink,
    encodeLink,
    fetchDescriptor,
    isTrinityStackError,
    MAX_DESCRIPTOR_BYTES,
    open,
    parse,
    stackId,
    type Accepted,
    type Descriptor,
    type Pointer,
} from "@parity/trinity-stack";
import { chain } from "@parity/trinity-stack/reader";

const log = createLogger("terminal:networks");

/** A Trinity stack: its link and the signed descriptor at its link. */
export interface TerminalStack {
    /** The stack's link, `polkadotapp://stack?key=0x…&url=…`. */
    pointer: string;
    /** The signed descriptor as served, which the core checks against the link's key. */
    descriptor: string;
}

export interface TerminalNetwork {
    /** The stack the core takes its chains, its network and its TLD from. */
    stack: TerminalStack;
}

function knownNetwork(name: keyof typeof stacks): TerminalNetwork {
    const { pointer, document } = stacks[name];
    return { stack: { pointer: encodeLink(pointer), descriptor: document } };
}

/**
 * The known stacks, as signed copies this package ships. A name passed as a
 * network fetches its stack's link and runs this copy when the source is
 * unreachable or serves nothing newer.
 */
export const TerminalNetworks = {
    "paseo-next-v2": knownNetwork("paseo-next-v2"),
    previewnet: knownNetwork("previewnet"),
    "pcf-devnet": knownNetwork("pcf-devnet"),
    polkadot: knownNetwork("polkadot"),
} as const satisfies Record<string, TerminalNetwork>;

export type TerminalNetworkName = keyof typeof TerminalNetworks;

/**
 * The network to pair and sign over: a name from {@link TerminalNetworks}, a
 * {@link TerminalNetwork}, or a stack's `polkadotapp://stack` link, its
 * descriptor URL or a `.json` descriptor file. The core runs only a signed
 * stack, so a descriptor URL or file must be signed by one of the known stacks.
 * Any other string, such as a CLI flag, typechecks and fails at run time.
 */
export type TerminalNetworkOption =
    | TerminalNetworkName
    | TerminalNetwork
    | `polkadotapp://${string}`
    | `https://${string}`
    | `${string}.json`
    | (string & {});

const LINK_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

function parseShipped(name: TerminalNetworkName): Descriptor {
    return parse(new TextEncoder().encode(stacks[name].document)).descriptor;
}

/**
 * Polkadot's Relay, Asset Hub, People and Bulletin genesis hashes, which with
 * the `dot` TLD are the values the core rejects unless the build config's
 * `reservedValues.allowed` is set (truapi `stack.rs`).
 */
const RESERVED_GENESIS = new Set(
    ["Relay", "AssetHub", "People", "Bulletin"].map((role) =>
        chain(parseShipped("polkadot"), role).genesisHash.toLowerCase(),
    ),
);

function usesReservedValues(descriptor: Descriptor): boolean {
    return (
        descriptor.tld === "dot" ||
        descriptor.chains.some((chain) => RESERVED_GENESIS.has(chain.genesisHash.toLowerCase()))
    );
}

/**
 * Each known stack with its pointer, to find it by key. Only a stack whose
 * shipped copy uses a reserved value may use one, so a testnet key cannot
 * sign a stack that claims Polkadot's.
 */
const KNOWN_STACKS = (Object.keys(TerminalNetworks) as TerminalNetworkName[]).map((name) => ({
    name,
    pointer: stacks[name].pointer,
    stack: TerminalNetworks[name].stack,
    allowsReservedValues: usesReservedValues(parseShipped(name)),
}));

/** The known stack signed with `pointer`'s key, as the core receives it. */
function knownCopy(pointer: Pointer): TerminalStack | undefined {
    return KNOWN_STACKS.find((known) => known.pointer.key === pointer.key)?.stack;
}

/**
 * The folder of `network`'s stack, as truapi-host-cli's `state_directory`
 * derives it: a known stack's name, else `stack-` and the first 16 bytes of the
 * SHA-256 of its stack id, in hex.
 */
export function stackDirectory(network: TerminalNetwork): string {
    const pointer = decodeLink(network.stack.pointer);
    const known = pointer.key && KNOWN_STACKS.find((stack) => stack.pointer.key === pointer.key);
    if (known) return known.name;
    return `stack-${createHash("sha256").update(stackId(pointer)).digest("hex").slice(0, 32)}`;
}

export async function resolveNetwork(
    network: TerminalNetworkOption = "paseo-next-v2",
): Promise<TerminalNetwork> {
    if (typeof network !== "string") return network;
    if (Object.hasOwn(TerminalNetworks, network)) {
        return {
            stack: await loadStack(TerminalNetworks[network as TerminalNetworkName].stack.pointer),
        };
    }
    const value = network.trim();
    if (!LINK_PATTERN.test(value) && !value.endsWith(".json")) {
        throw new Error(
            `Unknown network "${network}": pass one of ${Object.keys(TerminalNetworks).join(", ")}, a polkadotapp://stack link, a descriptor URL or a .json descriptor file. The SDK environments run on these stacks: ${Object.entries(
                STACK_NAMES,
            )
                .map(([environment, stack]) => `${environment} on ${stack}`)
                .join(", ")}.`,
        );
    }
    return { stack: await loadStack(value) };
}

/**
 * The stack at `value`: a link verified under its key, or a descriptor URL or
 * file verified under a known stack's key. A known stack runs its shipped copy
 * unless the source serves a newer one. Fails on an expired or unsigned stack.
 */
async function loadStack(value: string): Promise<TerminalStack> {
    let linkPointer: Pointer | undefined;
    if (LINK_PATTERN.test(value)) {
        linkPointer = new URL(value).searchParams.has("url") ? decodeLink(value) : { url: value };
    }
    let document: Uint8Array | undefined;
    try {
        document = linkPointer ? await fetchDescriptor(linkPointer.url) : await readFile(value);
    } catch (error) {
        throw new Error(`failed to read stack '${value}': ${messageOf(error)}`);
    }
    if (linkPointer && !document && !linkPointer.key) {
        throw new Error(
            `failed to read stack '${value}': ${linkPointer.url} is unreachable: a network error, a non-2xx status, a redirect (not followed), a timeout or a body over ${MAX_DESCRIPTOR_BYTES} bytes`,
        );
    }
    const pointer = linkPointer?.key ? linkPointer : findSigner(document!);
    if (!pointer?.key) {
        throw new Error(
            `stack '${value}' is not signed by a known stack (${Object.keys(TerminalNetworks).join(", ")}), and the core runs only a signed stack: pass its polkadotapp://stack link, which carries its key`,
        );
    }
    const known = knownCopy(pointer);
    let acceptance: Accepted;
    try {
        acceptance = accept(pointer, known && new TextEncoder().encode(known.descriptor), document);
    } catch (error) {
        throw new Error(`stack '${value}' is unusable: ${messageOf(error)}`);
    }
    if (acceptance.expired) {
        throw new Error(
            `stack '${value}' is unusable: the stack expired at ${acceptance.descriptor.expiresAt}`,
        );
    }
    if (acceptance.status !== "updated" && acceptance.status !== "unchanged") {
        log.warn("running the shipped copy of the stack, not the one at its source", {
            source: value,
            status: acceptance.status,
            ...(acceptance.status === "refused" && { refused: acceptance.refused }),
        });
    }
    return {
        pointer: known?.pointer ?? encodeLink(pointer),
        descriptor: new TextDecoder().decode(acceptance.document),
    };
}

/** The known stack whose key signs `document`. */
function findSigner(document: Uint8Array): Pointer | undefined {
    return KNOWN_STACKS.find(({ pointer }) => {
        try {
            return open(document, pointer).signed;
        } catch (error) {
            if (isTrinityStackError(error)) return false;
            throw error;
        }
    })?.pointer;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** What the adapter runs a network with. */
export interface NetworkChains {
    /** The stack as the core takes it: a `*.build.json` config and the descriptor it names. */
    stack: { config: Uint8Array; descriptor: Uint8Array };
    /** Each chain's genesis hash and its RPC endpoints, most preferred first. */
    chains: { genesisHash: string; rpc: string[] }[];
}

/**
 * The People, Bulletin and Asset Hub chains of `network`'s stack, checked
 * against its link's key. Fails when the stack is unsigned, its signature does
 * not verify, or it lacks one of those chains. Only a known stack whose shipped
 * copy uses Polkadot's genesis hashes or the `dot` TLD may use them.
 */
export function readNetworkChains(network: TerminalNetwork): NetworkChains {
    const pointer = decodeLink(network.stack.pointer);
    if (!pointer.key) {
        throw new Error(
            `stack ${network.stack.pointer} is unsigned: the core runs only a signed stack, whose link carries its key`,
        );
    }
    const descriptor = new TextEncoder().encode(network.stack.descriptor);
    const stackDescriptor = open(descriptor, pointer).descriptor;
    const allowed =
        KNOWN_STACKS.find((known) => known.pointer.key === pointer.key)?.allowsReservedValues ??
        false;
    // truapi `stack/build_config.rs`, format version 1.
    const config = {
        $v: 1,
        name: stackDirectory(network),
        link: network.stack.pointer,
        reservedValues: { allowed },
    };
    return {
        stack: { config: new TextEncoder().encode(JSON.stringify(config)), descriptor },
        chains: ["People", "Bulletin", "AssetHub"].map((role) => {
            const { genesisHash, rpc } = chain(stackDescriptor, role);
            return { genesisHash, rpc };
        }),
    };
}

if (import.meta.vitest) {
    const { afterEach, describe, expect, test, vi } = import.meta.vitest;
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const reservedValuesAllowed = (network: TerminalNetwork): boolean =>
        JSON.parse(new TextDecoder().decode(readNetworkChains(network).stack.config)).reservedValues
            .allowed;
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { generateSecret, parse, publicKey, sign } = await import("@parity/trinity-stack");

    /** `fetch` answering every URL with `body`, or with a 404 when there is none. */
    const serve = (body?: string) =>
        vi.stubGlobal("fetch", async () =>
            body === undefined ? new Response(null, { status: 404 }) : new Response(body),
        );

    describe("TerminalNetworks", () => {
        // The core routes every chain call by genesis hash, so two chains
        // sharing one would silently talk to the wrong chain.
        test("every preset is a signed stack of three distinct chains with wss endpoints", () => {
            for (const network of Object.values(TerminalNetworks)) {
                const { chains } = readNetworkChains(network);
                expect(new Set(chains.map((chain) => chain.genesisHash)).size).toBe(3);
                for (const chain of chains) {
                    expect(chain.rpc.length).toBeGreaterThan(0);
                    for (const endpoint of chain.rpc) expect(endpoint).toMatch(/^wss:\/\//);
                }
            }
        });
    });

    describe("resolveNetwork", () => {
        afterEach(() => vi.unstubAllGlobals());

        test("defaults to paseo-next-v2 and passes a network through", async () => {
            serve();
            const custom = { stack: { ...TerminalNetworks.polkadot.stack } };
            expect([await resolveNetwork(), await resolveNetwork(custom)]).toEqual([
                TerminalNetworks["paseo-next-v2"],
                custom,
            ]);
        });

        test("runs a known stack's descriptor file under that stack's link", async () => {
            const dir = await mkdtemp(join(tmpdir(), "terminal-stack-"));
            try {
                const file = join(dir, "polkadot.json");
                await writeFile(file, TerminalNetworks.polkadot.stack.descriptor);
                expect(await resolveNetwork(file)).toEqual(TerminalNetworks.polkadot);
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        });

        test("rejects a descriptor file no known stack signs", async () => {
            const { descriptor } = parse(
                new TextEncoder().encode(TerminalNetworks.polkadot.stack.descriptor),
            );
            const dir = await mkdtemp(join(tmpdir(), "terminal-stack-"));
            try {
                const file = join(dir, "other.json");
                await writeFile(
                    file,
                    sign(new TextEncoder().encode(JSON.stringify(descriptor)), generateSecret()),
                );
                await expect(resolveNetwork(file)).rejects.toThrow(
                    /is not signed by a known stack .* pass its polkadotapp:\/\/stack link/,
                );
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        });

        test("an unknown name fails listing the known stacks and the stack of each SDK environment", async () => {
            await expect(resolveNetwork("paseo")).rejects.toThrow(
                /^Unknown network "paseo": pass one of paseo-next-v2, previewnet, pcf-devnet, polkadot, .*paseo on paseo-next-v2/,
            );
        });

        test("a file that is not there fails with its path", async () => {
            await expect(resolveNetwork("./no-such-stack.json")).rejects.toThrow(
                /failed to read stack '\.\/no-such-stack\.json'/,
            );
        });
    });

    describe("resolveNetwork from a URL", () => {
        afterEach(() => vi.unstubAllGlobals());

        const fork = () => {
            const { descriptor } = parse(
                new TextEncoder().encode(TerminalNetworks.polkadot.stack.descriptor),
            );
            const secret = generateSecret();
            const url = "https://fork.example/.well-known/trinity-stack.json";
            return {
                link: encodeLink({ url, key: publicKey(secret) }),
                url,
                document: new TextDecoder().decode(
                    sign(new TextEncoder().encode(JSON.stringify(descriptor)), secret),
                ),
            };
        };

        test("a link with an unknown key runs that stack, without Polkadot's reserved values", async () => {
            const { link, document } = fork();
            serve(document);
            const network = await resolveNetwork(link);
            expect([network.stack.pointer, reservedValuesAllowed(network)]).toEqual([link, false]);
        });

        test("a plain descriptor URL of a known stack runs under that stack's link", async () => {
            serve(TerminalNetworks.polkadot.stack.descriptor);
            expect(await resolveNetwork("https://mirror.example/polkadot.json")).toEqual(
                TerminalNetworks.polkadot,
            );
        });

        test("a link without a key to a stack no known key signs is rejected", async () => {
            const { url, document } = fork();
            serve(document);
            await expect(resolveNetwork(encodeLink({ url }))).rejects.toThrow(
                /is not signed by a known stack/,
            );
        });

        test("a known stack's link that serves a document the reader rejects starts on the shipped copy and warns", async () => {
            serve("<html>maintenance</html>");
            const { configure } = await import("@parity/product-sdk-logger");
            const warnings: unknown[] = [];
            configure({ handler: (entry) => entry.level === "warn" && warnings.push(entry.data) });
            expect(await resolveNetwork(TerminalNetworks.polkadot.stack.pointer)).toEqual(
                TerminalNetworks.polkadot,
            );
            expect(warnings).toContainEqual(
                expect.objectContaining({ status: "refused", refused: "not-json" }),
            );
        });

        test("a name whose source is unreachable runs the shipped copy", async () => {
            serve();
            expect(await resolveNetwork("polkadot")).toEqual(TerminalNetworks.polkadot);
        });

        test("a name fetches its stack's source and warns when that source serves no stack", async () => {
            serve("<html>maintenance</html>");
            const { configure } = await import("@parity/product-sdk-logger");
            const warnings: unknown[] = [];
            configure({ handler: (entry) => entry.level === "warn" && warnings.push(entry.data) });
            expect(await resolveNetwork("previewnet")).toEqual(TerminalNetworks.previewnet);
            expect(warnings).toContainEqual(
                expect.objectContaining({ status: "refused", refused: "not-json" }),
            );
        });

        test("a known stack's link whose fetch fails falls back to the shipped copy", async () => {
            serve();
            expect(await resolveNetwork(TerminalNetworks.polkadot.stack.pointer)).toEqual(
                TerminalNetworks.polkadot,
            );
        });
    });

    describe("readNetworkChains", () => {
        test("rejects an unsigned stack and a descriptor its key did not sign", () => {
            const { pointer, descriptor } = TerminalNetworks.polkadot.stack;
            const url = decodeLink(pointer).url;
            expect(() =>
                readNetworkChains({ stack: { pointer: encodeLink({ url }), descriptor } }),
            ).toThrow(/is unsigned/);
            const otherKey = encodeLink({ url, key: publicKey(generateSecret()) });
            expect(() => readNetworkChains({ stack: { pointer: otherKey, descriptor } })).toThrow();
        });

        test("only a known stack whose shipped copy uses Polkadot's reserved values may use them", () => {
            const { descriptor } = parse(
                new TextEncoder().encode(TerminalNetworks.polkadot.stack.descriptor),
            );
            const secret = generateSecret();
            const fork = {
                stack: {
                    pointer: encodeLink({
                        url: "https://fork.invalid/stack.json",
                        key: publicKey(secret),
                    }),
                    descriptor: new TextDecoder().decode(
                        sign(new TextEncoder().encode(JSON.stringify(descriptor)), secret),
                    ),
                },
            };
            const allows = reservedValuesAllowed;
            expect({
                polkadot: allows(TerminalNetworks.polkadot),
                "pcf-devnet": allows(TerminalNetworks["pcf-devnet"]),
                "paseo-next-v2": allows(TerminalNetworks["paseo-next-v2"]),
                previewnet: allows(TerminalNetworks.previewnet),
                fork: allows(fork),
            }).toEqual({
                polkadot: true,
                "pcf-devnet": true,
                "paseo-next-v2": false,
                previewnet: false,
                fork: false,
            });
        });
    });
}
