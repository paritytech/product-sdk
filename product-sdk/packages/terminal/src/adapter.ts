// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The terminal's pairing host: the truapi Rust core every other host runs,
 * started in a Node worker thread through `@parity/truapi-host/node`.
 *
 * The core owns pairing with the user's wallet, the session, allowances and
 * signing requests. The terminal supplies what only it can: files on disk,
 * chain connections, the pairing QR and the answers to the core's reviews.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { createLogger } from "@parity/product-sdk-logger";
import { asProductId, createClient, createTransport, type TrUApiClient } from "@parity/truapi";
import type { AuthState, SessionUiInfo, TrUApiProductProvider } from "@parity/truapi-host";
import { getPublicKey } from "@scure/sr25519";
import {
    createHeadlessHostCallbacks,
    createNodePairingHostRuntime,
    type WorkerPairingHostRuntime,
} from "@parity/truapi-host/node";

import { describeCallError } from "./call-error.js";
import {
    approveAll,
    createApprovalCallbacks,
    type TerminalApprovals,
} from "./host-callbacks/approvals.js";
import { createChainProvider } from "./host-callbacks/chain.js";
import { createFileCoreStorage, createFileProductStorage } from "./host-callbacks/storage.js";
import { readNetworkChains, resolveNetwork, type TerminalNetworkOption } from "./networks.js";

const log = createLogger("terminal");

/** Pairing takes 80 to 110 s on Paseo, longer than the client's 120 s default leaves for slow phones. */
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;

/** How long logout waits for the wallet's disconnect notice to be submitted. */
const LOGOUT_NOTICE_TIMEOUT_MS = 30_000;

/** The paired wallet session: its root key, identity and usernames. */
export type TerminalSession = SessionUiInfo;

export interface TerminalAdapterOptions {
    /**
     * The product this CLI acts as: a dotNS id ending in `.dot`, `.paseo` or
     * `.testnet`, e.g. `"my-cli.dot"`, or `localhost`. Scopes accounts and storage.
     */
    appId: string;
    /**
     * The stack to pair and sign over: a name from `TerminalNetworks`, a
     * `TerminalNetwork`, or a stack's link, descriptor URL or descriptor file.
     * Defaults to `"paseo-next-v2"`.
     */
    network?: TerminalNetworkOption;
    /**
     * This app's own directory, holding the session (`core/`) and the product's
     * storage (`product/`). Defaults to `~/.polkadot-apps/<appId>`.
     */
    storageDir?: string;
    /** Shown on the phone while pairing. */
    hostMetadata?: { name?: string; version?: string; icon?: string };
    /** Answers the core's reviews and permission requests. Defaults to approving them. */
    approvals?: TerminalApprovals;
    /** Per-request timeout for product calls. Defaults to 300 s. */
    requestTimeoutMs?: number;
    /** The core's log level: `off` (default), `error`, `warn`, `info`, `debug` or `trace`. */
    logLevel?: string;
}

export interface LoginOptions {
    /** Shown by the wallet. */
    reason?: string;
    /** Called with the `polkadotapp://pair?…` link to show as a QR code. */
    onPairing?(deeplink: string): void;
}

export interface TerminalAdapter {
    readonly appId: string;
    readonly storageDir: string;
    /** The pairing host runtime, for anything this adapter does not wrap. */
    readonly runtime: WorkerPairingHostRuntime;
    /** The paired session, or `undefined` while there is none. */
    readonly session: TerminalSession | undefined;
    readonly authState: AuthState;
    /** Called on every auth state change. Returns an unsubscribe function. */
    onAuthStateChange(listener: (state: AuthState) => void): () => void;
    /** A truapi client acting as `productId`, by default the adapter's `appId`. */
    client(productId?: string): Promise<TrUApiClient>;
    /** Resolve with the session, pairing first when there is none. */
    login(options?: LoginOptions): Promise<TerminalSession>;
    /**
     * End the session and tell the paired wallet. Resolves once the wallet's
     * notice has been submitted; rejects when it could not be within 30 s. The
     * local session is cleared either way.
     */
    logout(): Promise<void>;
    /** Stop the core's thread. Idempotent. */
    destroy(): Promise<void>;
}

export function defaultStorageDir(appId: string): string {
    const name = appId.replace(/[^a-zA-Z0-9_.-]/g, "_");
    // "", "." and ".." would resolve to the shared folder or the home directory.
    if (!/[a-zA-Z0-9]/.test(name))
        throw new Error(`appId ${JSON.stringify(appId)} cannot name a storage directory`);
    return join(homedir(), ".polkadot-apps", name);
}

/** The order of the Ristretto group sr25519 scalars live in. */
const SR25519_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;

function littleEndianToBigInt(bytes: Uint8Array): bigint {
    let value = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]!);
    return value;
}

/**
 * The public keys an sr25519 secret can stand for, as the core reads it:
 * schnorrkel's canonical scalar first, then the ed25519-expanded form, whose
 * scalar is multiplied by the cofactor. `@scure/sr25519` takes only the
 * expanded form of a reduced scalar, so each reading is re-encoded that way.
 */
function statementPublicKeys(secret: Uint8Array): Uint8Array[] {
    const key = littleEndianToBigInt(secret.subarray(0, 32));
    const keys: Uint8Array[] = [];
    for (const scalar of [key, key >> 3n]) {
        const expanded = new Uint8Array(secret);
        let encoded = (scalar % SR25519_ORDER) << 3n;
        for (let i = 0; i < 32; i++) {
            expanded[i] = Number(encoded & 0xffn);
            encoded >>= 8n;
        }
        try {
            keys.push(getPublicKey(expanded));
        } catch {
            // Not a valid key in this reading.
        }
    }
    return keys;
}

export async function createTerminalAdapter(
    options: TerminalAdapterOptions,
): Promise<TerminalAdapter> {
    const { stack, chains } = readNetworkChains(await resolveNetwork(options.network));
    const storageDir = options.storageDir ?? defaultStorageDir(options.appId);
    const chainConnections = createChainProvider(
        new Map(chains.map((chain) => [chain.genesisHash, chain.rpc])),
    );

    let authState: AuthState = { tag: "Disconnected" };
    const listeners = new Set<(state: AuthState) => void>();
    const onAuthStateChange = (listener: (state: AuthState) => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    const runtime = await createNodePairingHostRuntime(
        createHeadlessHostCallbacks({
            coreStorage: createFileCoreStorage(storageDir),
            productStorage: createFileProductStorage(storageDir),
            chain: chainConnections.provider,
            auth: {
                authStateChanged(state) {
                    authState = state;
                    for (const listener of listeners) {
                        try {
                            listener(state);
                        } catch (cause) {
                            log.warn("auth state listener threw", { cause });
                        }
                    }
                },
            },
            servedChains: chains.map((chain) => chain.genesisHash),
            ...createApprovalCallbacks(options.approvals ?? approveAll),
        }),
        {
            hostConfig: {
                host: {
                    name: options.hostMetadata?.name ?? options.appId,
                    version: options.hostMetadata?.version,
                    icon: options.hostMetadata?.icon,
                    platform: "Cli",
                },
                platform: { type: process.platform, version: process.version },
                stack,
                pairing: { deeplinkScheme: "polkadotapp" },
            },
            logLevel: options.logLevel,
        },
    );
    await runtime.activateStoredSession().catch((cause: unknown) => {
        // No stored session is the normal first run; an unreadable or invalid
        // one is worth seeing, since the user is about to pair over it.
        if (String(cause).includes("stored auth session is absent")) log.debug("no stored session");
        else log.warn("could not restore the stored session", { cause });
    });

    interface ProductClient {
        provider: TrUApiProductProvider;
        client: TrUApiClient;
    }
    const clients = new Map<string, Promise<ProductClient>>();
    const productClient = (productId: string) => {
        let created = clients.get(productId);
        if (!created) {
            const creating = runtime
                .createProvider({ productId: asProductId(productId) })
                .then((provider) => {
                    // A core closes for good, on a frame error among others, so
                    // the next call opens a fresh one.
                    provider.subscribeClose?.(() => {
                        if (clients.get(productId) === creating) clients.delete(productId);
                    });
                    const client = createClient(
                        createTransport(provider, {
                            requestTimeoutMs:
                                options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
                        }),
                    );
                    return { provider, client };
                });
            created = creating;
            clients.set(productId, created);
            // A failed creation is not kept, so the next call tries again.
            created.catch(() => {
                if (clients.get(productId) === creating) clients.delete(productId);
            });
        }
        return created;
    };
    const client = (productId = options.appId) =>
        productClient(productId).then((created) => created.client);

    let destroyed: Promise<void> | undefined;
    return {
        appId: options.appId,
        storageDir,
        runtime,
        get session() {
            return authState.tag === "Connected" ? authState.value : undefined;
        },
        get authState() {
            return authState;
        },
        onAuthStateChange,
        client,

        async login(loginOptions = {}) {
            if (authState.tag === "Connected") return authState.value;
            const productClient = await client();
            return new Promise<TerminalSession>((resolve, reject) => {
                const stop = onAuthStateChange((state) => {
                    if (state.tag === "Pairing") loginOptions.onPairing?.(state.value.deeplink);
                    if (state.tag === "Connected") {
                        stop();
                        resolve(state.value);
                    }
                    if (state.tag === "LoginFailed") {
                        stop();
                        reject(new Error(`Login failed: ${state.value.reason}`));
                    }
                });
                const fail = (error: Error) => {
                    stop();
                    reject(error);
                };
                productClient.account
                    .requestLogin({ reason: loginOptions.reason })
                    .match(
                        (response) => {
                            if (response === "Rejected") fail(new Error("Login was rejected"));
                            // Connected while the client was being created, before the listener ran.
                            else if (authState.tag === "Connected") {
                                stop();
                                resolve(authState.value);
                            }
                        },
                        (error) =>
                            fail(new Error(`Login request failed: ${describeCallError(error)}`)),
                    )
                    .catch((error: unknown) =>
                        fail(error instanceof Error ? error : new Error(String(error))),
                    );
            });
        },

        async logout() {
            // The core signs the wallet's notice with the session's statement
            // key, which is gone once the session is.
            const statementKey =
                authState.tag === "Connected" ? await runtime.getDeviceStatementKey() : undefined;
            // Armed before disconnecting: the core sends the notice in the background.
            const notified = statementKey
                ? chainConnections.nextStatementSubmit(
                      statementPublicKeys(statementKey),
                      LOGOUT_NOTICE_TIMEOUT_MS,
                  )
                : undefined;
            await runtime.disconnectSession();
            if (notified && !(await notified)) {
                throw new Error(
                    `Signed out locally, but the wallet was not reached within ${LOGOUT_NOTICE_TIMEOUT_MS / 1000} s and may still list this session`,
                );
            }
        },

        destroy() {
            destroyed ??= (async () => {
                const open = await Promise.allSettled(clients.values());
                // The core may let open operations finish before it tears down,
                // and closes every product's core when it does. Chains stay up
                // until then, so an operation is not cut off partway.
                const tornDown = open.map(
                    (created) =>
                        new Promise<void>((resolve) => {
                            if (created.status !== "fulfilled") return resolve();
                            const { subscribeClose } = created.value.provider;
                            if (!subscribeClose) return resolve();
                            subscribeClose(() => resolve());
                        }),
                );
                try {
                    runtime.dispose();
                    await Promise.all(tornDown);
                } finally {
                    chainConnections.closeAll();
                }
            })();
            return destroyed;
        },
    };
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;
    const { mkdtemp, readdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { TerminalNetworks } = await import("./networks.js");
    const { encodeLink, generateSecret, parse, publicKey, sign } = await import(
        "@parity/trinity-stack"
    );

    // Real core, no network: a stack signed here whose every chain endpoint is a
    // closed local port.
    const { descriptor } = parse(
        new TextEncoder().encode(TerminalNetworks["paseo-next-v2"].stack.descriptor),
    );
    const secret = generateSecret();
    const offline = {
        stack: {
            pointer: encodeLink({
                url: "https://stack.invalid/stack.json",
                key: publicKey(secret),
            }),
            descriptor: new TextDecoder().decode(
                sign(
                    new TextEncoder().encode(
                        JSON.stringify({
                            ...descriptor,
                            chains: descriptor.chains.map((chain) => ({
                                ...chain,
                                rpc: ["ws://127.0.0.1:9"],
                            })),
                        }),
                    ),
                    secret,
                ),
            ),
        },
    };

    describe("statementPublicKeys", () => {
        test("reads a canonical secret and an expanded one as the same key", async () => {
            const { secretFromSeed } = await import("@scure/sr25519");
            const expanded = secretFromSeed(new Uint8Array(32).fill(7));
            let scalar = (littleEndianToBigInt(expanded.subarray(0, 32)) >> 3n) % SR25519_ORDER;
            const canonical = new Uint8Array(expanded);
            for (let i = 0; i < 32; i++) {
                canonical[i] = Number(scalar & 0xffn);
                scalar >>= 8n;
            }
            const publicKey = getPublicKey(expanded);
            expect([
                statementPublicKeys(canonical)[0],
                statementPublicKeys(expanded).at(-1),
            ]).toEqual([publicKey, publicKey]);
        });
    });

    describe("createTerminalAdapter", () => {
        // Offline, the core shows the pairing link, then fails pairing when it
        // cannot reach the statement store, naming the endpoint.
        test("starts without a session, shows a pairing link, keeps the device identity and reports an unreachable chain", async () => {
            const storageDir = await mkdtemp(join(tmpdir(), "terminal-adapter-"));
            const adapter = await createTerminalAdapter({
                appId: "terminal-test.dot",
                network: offline,
                storageDir,
            });
            try {
                const before = adapter.session;
                const deeplinks: string[] = [];
                const ended = await adapter
                    .login({ onPairing: (link) => deeplinks.push(link) })
                    .then(
                        () => "resolved",
                        (error: Error) => error.message,
                    );
                const stored = (await readdir(join(storageDir, "core"))).map(
                    (file) => file.split("-")[0],
                );
                expect({
                    before,
                    deeplinks: deeplinks.map((link) =>
                        /^polkadotapp:\/\/pair\?handshake=[0-9a-f]+$/.test(link),
                    ),
                    stored,
                    ended: ended.includes("Could not connect to ws://127.0.0.1:9"),
                }).toEqual({
                    before: undefined,
                    deeplinks: [true],
                    stored: ["PairingDeviceIdentity"],
                    ended: true,
                });
            } finally {
                await adapter.destroy();
                await rm(storageDir, { recursive: true, force: true });
            }
        }, 30_000);
    });
}
