// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test fakes for `@parity/product-sdk-host`.
 *
 * The host reaches its container through one cached `TrUApiClient`.
 * `createFakeHost()` injects a fake via `setTruApiClient` so every accessor
 * (`getHostLocalStorage`, `getAccountsProvider`, `getStatementStore`, `getTruApi`,
 * …) resolves against it and `isInsideContainer()` reports `true` — which also
 * makes a default `SignerManager`, `local-storage` auto-detection, and the
 * `statement-store` / `cloud-storage` host paths testable.
 *
 * `system.getProductContext` returns `"fake-app.dot"` so `createApp()` can
 * resolve its host identity.
 *
 * Of the `chain` domain only `getChainInfo` is modeled, so host chain discovery
 * (and `getChainAPI()` on top of it) resolves in tests; see the `chainInfo`
 * option. Not modeled: the rest of the PAPI `chain` JSON-RPC surface behind
 * `getHostProvider()` — there's no chain-read fake, by design; the host owns RPC
 * selection — the `system` domain's `info`, and the
 * `chat` / `coinPayment` / `contacts` / `entropy` / `expandedCard` /
 * `funding` / `fundingProvider` / `game` / `locale` / `nftPurse` / `notifications` / `payment` / `permissions` / `pocket` /
 * `renderer` / `resourceAllocation` / `scanner` / `theme` / `honour` domains, and
 * signing's `createAndSubmitTransaction` / `submitTransaction` / `queryGroup` /
 * `observeGroup` / `listGroups`. A funding provider's worker is tested against
 * `createFakeFundingHost` instead, which models the funding core.
 * Touching an unmodeled domain throws a descriptive error
 * rather than failing with `undefined is not a function`.
 *
 * @packageDocumentation
 */
import type {
    ObservableLike,
    Observer,
    ProductId,
    Subscription,
    TrUApiClient,
} from "@parity/truapi";
import { errAsync, okAsync } from "neverthrow";

import type { HostChainIdentifier } from "./chain-discovery.js";
import { makeObservable } from "./fake-observable.js";

import { type HostConnectionStatus, emitConnectionStatus, setTruApiClient } from "./transport.js";

export { setTruApiClient, emitConnectionStatus };

/**
 * The public surface of a generated truapi domain client. `keyof` skips private
 * members, so this is the shape a plain object can implement — the classes
 * themselves are unimplementable outside truapi because of their
 * `private transport`.
 */
type PublicSurface<C> = { [K in keyof C]: C[K] };

/**
 * `TrUApiClient` seen through public surfaces only. The fake is checked against
 * this member-by-member, so drift from the generated client — a renamed method,
 * a changed request or response type — fails compilation here instead of
 * surfacing as a runtime mismatch in consumers' tests.
 */
type PublicTruApiClient = { [D in keyof TrUApiClient]: PublicSurface<TrUApiClient[D]> };

/** Inlined to keep the `truapi` facade out of this entry's bundle. */
function toHex(bytes: Uint8Array): `0x${string}` {
    return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Receives the value a subscribed storage key holds after a change, `undefined` once cleared. */
type LocalStorageWatcher = (value?: `0x${string}`) => void;

function fakeSubscription(): Subscription {
    return { unsubscribe: () => {}, subscriptionId: "fake-subscription" };
}

/** An `ObservableLike` that never emits. Drive statement delivery with `createFakeStatementTransport`. */
function inertObservable<Item, Reason = never>(): ObservableLike<Item, Reason> {
    return makeObservable(() => fakeSubscription());
}

/**
 * An `ObservableLike` that emits `item` once, asynchronously. The microtask defer
 * matters: the caller assigns its subscription handle from the return value, so
 * the item must arrive after `subscribe()` returns, not during it.
 */
function oneShotObservable<Item>(item: Item): ObservableLike<Item> {
    return makeObservable((observer) => {
        queueMicrotask(() => observer?.next?.(item));
        return fakeSubscription();
    });
}

/**
 * A domain the fake deliberately doesn't model (see the module header). Any
 * member access throws with a pointer here, instead of the bare TypeError an
 * empty stub would give. The empty-object cast is the one concession a Proxy
 * needs; every modeled domain is checked structurally.
 *
 * `modeled` carries the members that _are_ implemented, for a domain where the
 * fake covers some calls but not the whole surface.
 */
function notModeled<D extends keyof TrUApiClient>(
    domain: D,
    modeled?: Partial<PublicSurface<TrUApiClient[D]>>,
): PublicSurface<TrUApiClient[D]> {
    return new Proxy((modeled ?? {}) as PublicSurface<TrUApiClient[D]>, {
        get(target, member) {
            if (member in target) return target[member as keyof typeof target];
            // Stay quiet for inspection probes (console.log, await-resolution).
            if (typeof member === "symbol" || member === "then") return undefined;
            throw new Error(
                `createFakeTruApiClient: \`${domain}.${member}\` is not modeled by the fake. See the @parity/product-sdk-host/testing module docs for what is covered.`,
            );
        },
    });
}

/** Deterministic `0x`-prefixed preimage key derived from a hex value (FNV-1a). */
function preimageKey(hexValue: string): `0x${string}` {
    let h = 0x811c9dc5;
    for (let i = 0; i < hexValue.length; i++) {
        h ^= hexValue.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return `0x${(h >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * What a fake host reports through `chain.getChainInfo`: the network id it is
 * configured for, and a genesis hash per chain role it serves.
 *
 * Roles left out are answered `NotSupported`, exactly as a host that does not
 * serve them. Use the genesis hashes the descriptors expose (e.g.
 * `paseo_asset_hub.genesis`) if the test drives `getChainAPI()`, since the
 * environment is derived by matching the asset hub genesis against the bundle.
 */
export interface FakeChainInfo {
    /** Ecosystem the fake host claims, e.g. `"paseo"`. */
    network: string;
    /** Genesis hash per chain role served. */
    chains: Partial<Record<HostChainIdentifier, `0x${string}`>>;
}

/** Options for {@link createFakeTruApiClient}. */
export interface CreateFakeTruApiClientOptions {
    /** `account.getUserId` primary username. Default `"alice.dot"`. */
    primaryUsername?: string;
    /** Product-account public key. Default 32 bytes of `0x11`. */
    publicKey?: Uint8Array;
    /** Bytes returned by the signing domain (signatures / proofs / transactions). Default 64 bytes of `0x22`. */
    signature?: Uint8Array;
    /** Whether `system.featureSupported` reports the chain supported. Default `true`. */
    chainSupported?: boolean;
    /** Seed the in-memory host localStorage, keyed by storage key. */
    localStorage?: Record<string, Uint8Array>;
    /** Legacy accounts returned by `account.getLegacyAccounts`. Default none. */
    legacyAccounts?: Array<{ publicKey: Uint8Array; name: string }>;
    /** Seed the in-memory preimage store, keyed by the `0x` preimage key. */
    preimages?: Record<string, Uint8Array>;
    /**
     * What `chain.getChainInfo` reports. Omit to model a host predating chain
     * discovery: the call is refused as `Unsupported`, so `getHostChainInfo`
     * resolves `null` and `getChainAPI` needs an explicit environment.
     */
    chainInfo?: FakeChainInfo;
}

/**
 * Build a fake `TrUApiClient` covering the domains the host accessors use:
 * `localStorage` (real in-memory KV, changes observable through `subscribe`),
 * `account` / `signing` (canned data), `statementStore`, `preimage`, and
 * `system`. Unmodeled domains (`chain` et al — see the module header) throw on
 * member access.
 */
export function createFakeTruApiClient(options?: CreateFakeTruApiClientOptions): TrUApiClient {
    const primaryUsername = options?.primaryUsername ?? "alice.dot";
    const publicKey = toHex(options?.publicKey ?? new Uint8Array(32).fill(0x11));
    const signature = toHex(options?.signature ?? new Uint8Array(64).fill(0x22));
    const chainSupported = options?.chainSupported ?? true;
    const chainInfo = options?.chainInfo;

    // Real in-memory KV (hex values) so getHostLocalStorage()/createLocalKvStore() round-trip.
    const kv = new Map<string, `0x${string}`>();
    for (const [key, value] of Object.entries(options?.localStorage ?? {})) {
        kv.set(key, toHex(value));
    }

    // Live `localStorage.subscribe` streams, per observed key. A write or clear
    // that leaves the stored bytes as they were notifies nobody, matching the
    // host.
    const watchers = new Map<string, Set<LocalStorageWatcher>>();
    let localStorageSubscriptions = 0;

    function watchersFor(key: string): Set<LocalStorageWatcher> {
        const existing = watchers.get(key);
        if (existing) return existing;
        const created = new Set<LocalStorageWatcher>();
        watchers.set(key, created);
        return created;
    }

    function emitChange(key: string, value?: `0x${string}`) {
        for (const deliver of watchers.get(key) ?? []) deliver(value);
    }

    const legacyAccounts = (options?.legacyAccounts ?? []).map((a) => ({
        publicKey: toHex(a.publicKey),
        name: a.name,
    }));

    // Preimage store (hex key -> hex value), for getPreimageManager() and submit/lookup round-trips.
    const preimages = new Map<string, `0x${string}`>();
    for (const [key, value] of Object.entries(options?.preimages ?? {})) {
        preimages.set(key, toHex(value));
    }

    // Typed against the generated client's public surface: every method below is
    // structurally checked, so a truapi signature change breaks this file's build,
    // not a consumer's test run. `notModeled(domain, modeled)` is the exception:
    // its `modeled` argument is `Partial`, so renames there surface at runtime.
    const client: PublicTruApiClient = {
        // A literal rather than `notModeled`, to keep all four members
        // exhaustively checked (see above).
        localStorage: {
            read: ({ key }) => okAsync({ value: kv.get(key) }),
            write: ({ key, value }) => {
                if (kv.get(key) !== value) {
                    kv.set(key, value);
                    emitChange(key, value);
                }
                return okAsync(undefined);
            },
            clear: ({ key }) => {
                if (kv.delete(key)) emitChange(key, undefined);
                return okAsync(undefined);
            },
            subscribe: ({ request: { key } }) =>
                makeObservable((observer) => {
                    const deliver: LocalStorageWatcher = (value) => observer?.next?.({ value });
                    let stopped = false;
                    // The current value lands after `subscribe()` returns, so the
                    // caller holds its handle first. Registering the watcher only
                    // then also keeps a same-tick write from arriving twice: the
                    // deferred read already sees it.
                    queueMicrotask(() => {
                        if (stopped) return;
                        deliver(kv.get(key));
                        watchersFor(key).add(deliver);
                    });
                    localStorageSubscriptions += 1;
                    return {
                        unsubscribe: () => {
                            stopped = true;
                            watchers.get(key)?.delete(deliver);
                        },
                        subscriptionId: `fake-local-storage-${localStorageSubscriptions}`,
                    };
                }),
        },
        account: {
            getUserId: () => okAsync({ primaryUsername }),
            requestLogin: () => okAsync("Success"),
            getAccount: () => okAsync({ account: { publicKey } }),
            getAccountAlias: () =>
                okAsync({ context: toHex(new Uint8Array([1])), alias: toHex(new Uint8Array([2])) }),
            getLegacyAccounts: () => okAsync({ accounts: legacyAccounts }),
            createAccountProof: () =>
                okAsync({
                    proof: signature,
                    contextualAlias: {
                        context: toHex(new Uint8Array([1])),
                        alias: toHex(new Uint8Array([2])),
                    },
                    ringIndex: 0,
                    ringRevision: 0,
                }),
            registerRingVrfKey: () => okAsync(publicKey),
            listRingVrfKeys: () => okAsync([]),
            ringVrfSign: () => okAsync(signature),
            signVrf: () => okAsync({ preOutput: publicKey, proof: signature }),
            connectionStatusSubscribe: () => inertObservable(),
        },
        signing: notModeled("signing", {
            createTransaction: () => okAsync({ transaction: signature }),
            createTransactionWithLegacyAccount: () => okAsync({ transaction: signature }),
            signRaw: () => okAsync({ signature }),
            signRawWithLegacyAccount: () => okAsync({ signature }),
            signRawUnwatermarkedDeprecated: () => okAsync({ signature }),
            signRawUnwatermarkedDeprecatedWithLegacyAccount: () => okAsync({ signature }),
            signPayload: () => okAsync({ signature }),
            signPayloadWithLegacyAccount: () => okAsync({ signature }),
        }),
        statementStore: {
            subscribe: () => inertObservable(),
            createProof: () =>
                okAsync({ proof: { tag: "Sr25519", value: { signature, signer: publicKey } } }),
            createProofAuthorized: () =>
                okAsync({ proof: { tag: "Sr25519", value: { signature, signer: publicKey } } }),
            submit: () => okAsync(undefined),
        },
        // `info` is not modeled; it still throws.
        system: notModeled("system", {
            handshake: () => okAsync(undefined),
            featureSupported: () => okAsync({ supported: chainSupported }),
            navigateTo: () => okAsync(undefined),
            getProductContext: () => okAsync({ productId: "fake-app.dot" as ProductId }),
        }),
        preimage: {
            lookupSubscribe: ({ request: { key } }) =>
                oneShotObservable({ value: preimages.get(key) }),
            submit: (value) => {
                const key = preimageKey(value);
                preimages.set(key, value);
                return okAsync(key);
            },
        },
        // Only `getChainInfo` is modeled; the rest of the domain still throws.
        chain: notModeled("chain", {
            getChainInfo: ({ chain }) => {
                if (!chainInfo) return errAsync({ tag: "Unsupported" } as const);
                const genesisHash = chainInfo.chains[chain];
                if (!genesisHash) {
                    return errAsync({
                        tag: "Domain",
                        value: { tag: "V1", value: { tag: "NotSupported" } },
                    } as const);
                }
                return okAsync({ network: chainInfo.network, chain, genesisHash });
            },
        }),
        chat: notModeled("chat"),
        coinPayment: notModeled("coinPayment"),
        contacts: notModeled("contacts"),
        entropy: notModeled("entropy"),
        expandedCard: notModeled("expandedCard"),
        game: notModeled("game"),
        locale: notModeled("locale"),
        nftPurse: notModeled("nftPurse"),
        notifications: notModeled("notifications"),
        payment: notModeled("payment"),
        permissions: notModeled("permissions"),
        pocket: notModeled("pocket"),
        renderer: notModeled("renderer"),
        resourceAllocation: notModeled("resourceAllocation"),
        scanner: notModeled("scanner"),
        theme: notModeled("theme"),
        honour: notModeled("honour"),
        // Served by `createFakeFundingHost`, which builds on this client.
        funding: notModeled("funding"),
        fundingProvider: notModeled("fundingProvider"),
    };

    // A plain downcast, not an `unknown` bridge: each generated class is
    // assignable to its `PublicSurface`, and TS has already verified every fake
    // member against the generated signatures in the annotation above.
    return client as TrUApiClient;
}

/**
 * A `beforeEach`-registered test hook, e.g. Vitest's `onTestFinished`. Read off
 * `globalThis` so we couple to no test framework: present under Vitest's globals
 * mode, absent everywhere else (Jest, `node:test`, plain scripts).
 */
type TestFinishedHook = (fn: () => void) => void;

/** Handle returned by {@link createFakeHost}. */
export interface FakeHost extends Disposable {
    /** The injected fake client (also what `getTruApi()` returns). */
    client: TrUApiClient;
    /**
     * Push a status to `subscribeConnectionStatus` subscribers, so a product's
     * reconnecting / offline UI can be exercised. `dispose()` already reports
     * `"disconnected"`; use this to drive the states in between.
     */
    emitConnectionStatus(status: HostConnectionStatus): void;
    /** Clear the override. Idempotent; safe to call more than once. */
    dispose(): void;
    /** `using host = createFakeHost()` restores the real client at scope end. */
    [Symbol.dispose](): void;
}

/**
 * Inject a fake client via {@link setTruApiClient} and return a disposer.
 *
 * Cleanup is guaranteed three ways, so a forgotten reset can't leak the override
 * into the next test or file: prefer `using` (scope-end disposal), otherwise the
 * handle self-registers `onTestFinished` when created inside a Vitest run, and
 * `dispose()` is always there to call by hand.
 *
 * @example
 * ```ts
 * import { createFakeHost } from "@parity/product-sdk-host/testing";
 *
 * test("host storage is reachable", async () => {
 *   using host = createFakeHost({ primaryUsername: "carol.dot" });
 *   // getHostLocalStorage(), getAccountsProvider(), a default SignerManager, etc.
 *   // resolve the fake; the real client is restored when the test scope ends.
 * });
 * ```
 */
export function createFakeHost(options?: CreateFakeTruApiClientOptions): FakeHost {
    const client = createFakeTruApiClient(options);
    setTruApiClient(client);

    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        setTruApiClient(null);
    };

    // Best-effort auto-cleanup for the common case (a bare `const host =
    // createFakeHost()` with no `using` and no manual reset). Under Vitest's
    // globals mode `onTestFinished` is on `globalThis`; elsewhere it's absent and
    // we quietly rely on `using` / manual `dispose()`.
    const onTestFinished = (globalThis as { onTestFinished?: TestFinishedHook }).onTestFinished;
    if (typeof onTestFinished === "function") {
        try {
            onTestFinished(dispose);
        } catch {
            // Not inside a running test (e.g. called at module scope) — ignore.
        }
    }

    return {
        client,
        emitConnectionStatus,
        dispose,
        [Symbol.dispose]: dispose,
    };
}

// The funding core fake, for a funding provider's worker.
export {
    FAST_FUNDING_TIMING,
    createFakeFundingHost,
    resumeAtEveryCheckpoint,
} from "./funding/fake.js";
// Names the step of an update the fake recorded, such as `"Crediting"`.
export { updateName } from "./funding/order.js";
export type {
    FakeCancelConfirmation,
    FakeCancelOutcome,
    FakeFundingCall,
    FakeFundingCancel,
    FakeFundingHost,
    FakeFundingHostOptions,
    FakeFundingLogEntry,
    FakeFundingSession,
    ResumeDriver,
    ResumeExpectation,
} from "./funding/fake.js";

if (import.meta.vitest) {
    // Round-trip guard: drive the fake through the *real* host accessors.
    const { describe, test, expect, afterEach } = import.meta.vitest;
    const { getHostLocalStorage, getStatementStore, isInsideContainer } = await import(
        "./container.js"
    );
    const { getAccountsProvider } = await import("./accounts.js");
    const { getHostChainInfo } = await import("./chain-discovery.js");
    const { getPreimageManager } = await import("./truapi.js");

    /** Resolve once the microtask a subscription defers its first item to has run. */
    const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

    /** Collect everything `localStorage.subscribe` delivers for one key. */
    function watchKey(client: TrUApiClient, key: string) {
        const values: Array<`0x${string}` | undefined> = [];
        const subscription = client.localStorage
            .subscribe({ request: { key } })
            .subscribe({ next: ({ value }) => values.push(value) });
        return { values, subscription };
    }

    const lookupOnce = (
        manager: NonNullable<Awaited<ReturnType<typeof getPreimageManager>>>,
        key: `0x${string}`,
    ) =>
        new Promise<Uint8Array | null>((resolve) => {
            manager.lookup(key, (preimage) => {
                if (preimage !== null) resolve(preimage);
            });
        });

    afterEach(() => setTruApiClient(null));

    describe("createFakeHost / createFakeTruApiClient", () => {
        test("provides the app's host product context", async () => {
            const host = createFakeHost();
            const context = await host.client.system.getProductContext().match(
                (value) => value,
                () => null,
            );
            expect(context).toEqual({ productId: "fake-app.dot" });
        });

        test("host localStorage round-trips through the real adapter", async () => {
            createFakeHost();
            const ls = await getHostLocalStorage();
            expect(ls).not.toBeNull();
            await ls?.writeString("k", "v");
            expect(await ls?.readString("k")).toBe("v");
            await ls?.writeJSON("j", { a: 1 });
            expect(await ls?.readJSON("j")).toEqual({ a: 1 });
            expect(await ls?.readString("missing")).toBe("");
        });

        test("seeded localStorage is readable", async () => {
            createFakeHost({ localStorage: { greeting: new TextEncoder().encode("hi") } });
            const ls = await getHostLocalStorage();
            expect(await ls?.readString("greeting")).toBe("hi");
        });

        test("localStorage.subscribe reports the current value, then every change", async () => {
            const host = createFakeHost({ localStorage: { k: new TextEncoder().encode("one") } });
            const seen = watchKey(host.client, "k");
            await flushMicrotasks();
            expect(seen.values).toEqual(["0x6f6e65"]);

            const ls = await getHostLocalStorage();
            await ls?.writeString("k", "two");
            await ls?.writeString("k", "two");
            await ls?.clear("k");
            await ls?.clear("k");
            // The unchanged write and the second clear are silent.
            expect(seen.values).toEqual(["0x6f6e65", "0x74776f", undefined]);

            seen.subscription.unsubscribe();
            await ls?.writeString("k", "three");
            expect(seen.values).toHaveLength(3);
        });

        test("a localStorage subscription starts empty for an absent key and ignores others", async () => {
            const host = createFakeHost();
            const seen = watchKey(host.client, "mine");
            await flushMicrotasks();
            expect(seen.values).toEqual([undefined]);

            const ls = await getHostLocalStorage();
            await ls?.writeString("theirs", "x");
            await ls?.writeString("mine", "y");
            expect(seen.values).toEqual([undefined, "0x79"]);
        });

        test("accounts provider resolves the configured user", async () => {
            createFakeHost({ primaryUsername: "carol.dot" });
            const accounts = await getAccountsProvider();
            expect(accounts).not.toBeNull();
            const userId = await accounts?.getUserId().match(
                (v) => v,
                () => null,
            );
            expect(userId?.primaryUsername).toBe("carol.dot");
        });

        test("signVrf round-trips through the real adapter", async () => {
            // The fake is the only way a product can test a VRF flow: there is no
            // dev-provider implementation and the e2e test host does not expose the
            // call. So the fake's wire shape has to stay decodable by the adapter.
            createFakeHost();
            const accounts = await getAccountsProvider();
            const signature = await accounts
                ?.signVrf({ dotNsIdentifier: "app.dot" }, new Uint8Array([1]), [
                    { label: new Uint8Array([2]), value: new Uint8Array([3]) },
                ])
                .match(
                    (s) => s,
                    () => null,
                );
            expect(signature?.preOutput).toBeInstanceOf(Uint8Array);
            expect(signature?.proof).toBeInstanceOf(Uint8Array);
            expect(signature?.preOutput).toHaveLength(32);
            expect(signature?.proof).toHaveLength(64);
        });

        test("chain discovery is refused by default, so a legacy host is modeled", async () => {
            createFakeHost();
            // Refused, not unmodeled: a bare `getChainAPI("paseo")` in a consumer
            // test must not warn about the fake on every call.
            expect(await getHostChainInfo(["AssetHub"])).toBeNull();
        });

        test("chainInfo drives discovery, with unserved roles left out", async () => {
            createFakeHost({
                chainInfo: { network: "paseo", chains: { AssetHub: "0xaa", Bulletin: "0xbb" } },
            });
            expect(await getHostChainInfo(["AssetHub", "Bulletin", "People"])).toEqual({
                network: "paseo",
                chains: { AssetHub: "0xaa", Bulletin: "0xbb" },
            });
        });

        test("the rest of the chain domain still reports itself unmodeled", async () => {
            const host = createFakeHost();
            expect(() => (host.client.chain as { chainName?: unknown }).chainName).toThrow(
                /not modeled by the fake/,
            );
        });

        test("statement store resolves", async () => {
            createFakeHost();
            expect(await getStatementStore()).not.toBeNull();
        });

        test("preimage manager reads seeded bytes and round-trips submit -> lookup", async () => {
            createFakeHost({ preimages: { "0xabc": new Uint8Array([1, 2, 3]) } });
            const pm = await getPreimageManager();
            expect(pm).not.toBeNull();

            const seeded = await lookupOnce(pm!, "0xabc");
            expect(Array.from(seeded ?? [])).toEqual([1, 2, 3]);

            const key = await pm!.submit(new Uint8Array([9, 9]));
            const back = await lookupOnce(pm!, key);
            expect(Array.from(back ?? [])).toEqual([9, 9]);
        });

        test("isInsideContainer is true while set, false after dispose", async () => {
            const host = createFakeHost();
            expect(await isInsideContainer()).toBe(true);
            host.dispose();
            expect(await isInsideContainer()).toBe(false);
            expect(await getHostLocalStorage()).toBeNull();
        });

        test("Symbol.dispose clears the override and dispose is idempotent", async () => {
            {
                using host = createFakeHost();
                expect(await isInsideContainer()).toBe(true);
                host.dispose(); // explicit + scope-end Symbol.dispose must not double-clear badly
            }
            expect(await isInsideContainer()).toBe(false);
        });
    });
}
