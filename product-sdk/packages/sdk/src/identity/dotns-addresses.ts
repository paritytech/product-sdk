// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Where the dotNS contract addresses come from.
 *
 * Every entry point in `./dotns-registry.js` asks {@link resolveDotNsAddresses}
 * rather than reaching for a constant, so "which address do I call?" has one
 * answer and the gateway walk can plug in behind it without touching them.
 */
import {
    type AbiEntry,
    type ContractRuntime,
    QUERY_FALLBACK_ORIGIN,
    createContract,
} from "@parity/product-sdk-contracts";
import { type Environment, environmentOfGenesis } from "@parity/product-sdk-descriptors/stacks";
import { type Result, err, ok } from "@parity/result";
import {
    DOTNS_ADDRESSES,
    DOTNS_POP_CONTROLLER_ABI,
    DOTNS_PROTOCOL_REGISTRY_ABI,
    DOTNS_ROOT_GATEWAY_DISPATCHER_ABI,
} from "./dotns-abis.js";
import { DotNsError } from "./dotns-errors.js";
import type { SS58String } from "polkadot-api";
import type { DotNsClientOptions } from "./dotns-registry.js";

type HexString = `0x${string}`;

export interface DotNsAddresses {
    registry: HexString;
    reverseResolver: HexString;
    resolver: HexString;
    registrarController: HexString;
    popRules: HexString;
    protocolRegistry: HexString;
}

/**
 * The `DotnsProtocolRegistry.get(bytes32)` key each role answers under, from
 * `DotnsConstants`. Solidity's `bytes32("name")` is the UTF-8 bytes
 * right-padded with zeros, which is what these literals are.
 *
 * Two are not the name you would guess, and guessing wrong is silent: `get`
 * answers with a live address for the contract you did not want, and it
 * surfaces much later as a revert. `registrarController` is the commit-reveal
 * controller, key `controller` — `registrar` is the ERC-721 holding name
 * ownership. `resolver` is the forward address resolver — `contentResolver`
 * holds contenthash and text records, which `resolveDotNsContentResolver` reads.
 *
 * `protocolRegistry` has no key at all, so it cannot be looked up in the
 * registry it is. The walk reaches it via `popController.protocolRegistry()`.
 */
export const DOTNS_REGISTRY_KEYS = {
    registry: "0x7265676973747279000000000000000000000000000000000000000000000000",
    registrarController: "0x636f6e74726f6c6c657200000000000000000000000000000000000000000000",
    reverseResolver: "0x726576657273655265736f6c7665720000000000000000000000000000000000",
    resolver: "0x7265736f6c766572000000000000000000000000000000000000000000000000",
    popRules: "0x706f7052756c6573000000000000000000000000000000000000000000000000",
} as const satisfies Record<Exclude<keyof DotNsAddresses, "protocolRegistry">, HexString>;

/**
 * `bytes32("contentResolver")`: the protocol registry key of
 * `DotnsContentResolver`, the resolver that holds text records such as a
 * product's `manifest` and a person's `profile`. Not a member of
 * {@link DOTNS_REGISTRY_KEYS}, because nothing here pins its address or builds
 * a call against it: a text-record read resolves it from the chain through
 * {@link resolveDotNsContentResolver}.
 */
export const DOTNS_CONTENT_RESOLVER_KEY: HexString =
    "0x636f6e74656e745265736f6c7665720000000000000000000000000000000000";

/**
 * `bytes32("nameWhitelist")`: the protocol registry key of `DotnsNameWhitelist`,
 * which holds governance grants. Read from the chain when a grant is checked,
 * as the content resolver is; the registry answers the zero address on a
 * deployment without a whitelist.
 */
export const DOTNS_NAME_WHITELIST_KEY: HexString =
    "0x6e616d6557686974656c69737400000000000000000000000000000000000000";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function isZero(addr: unknown): boolean {
    return typeof addr === "string" && addr.toLowerCase() === ZERO_ADDRESS;
}

/** viem checksums every decoded `address`, so a read is EIP-55 whatever the chain sent. */
export function sameAddress(a: unknown, b: unknown): boolean {
    return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

/** A per-runtime, per-key cache of chain reads that cannot change under us. */
export type RuntimeCache<T> = WeakMap<ContractRuntime, Map<string, Promise<Result<T, DotNsError>>>>;

/**
 * Read `key` once per runtime and hand every later caller the same answer.
 *
 * Stores the in-flight promise rather than the resolved value, so concurrent
 * first calls share one read instead of racing. A failed read is dropped from
 * the cache: those are usually the RPC blinking rather than the deployment
 * moving, and keeping one would strand the client for the life of the runtime.
 */
export function cachedPerRuntime<T>(
    cache: RuntimeCache<T>,
    runtime: ContractRuntime,
    key: string,
    load: () => Promise<Result<T, DotNsError>>,
): Promise<Result<T, DotNsError>> {
    let byKey = cache.get(runtime);
    if (!byKey) {
        byKey = new Map();
        cache.set(runtime, byKey);
    }
    const cached = byKey.get(key);
    if (cached) return cached;

    const pending = load();
    byKey.set(key, pending);
    pending.then((result) => {
        if (!result.ok) byKey?.delete(key);
    });
    return pending;
}

function withOverrides(base: DotNsAddresses, opts: DotNsClientOptions): DotNsAddresses {
    return {
        registry: opts.registryAddress ?? base.registry,
        reverseResolver: opts.reverseResolverAddress ?? base.reverseResolver,
        resolver: opts.resolverAddress ?? base.resolver,
        registrarController: opts.registrarControllerAddress ?? base.registrarController,
        popRules: opts.popRulesAddress ?? base.popRules,
        protocolRegistry: opts.protocolRegistryAddress ?? base.protocolRegistry,
    };
}

const walkCache: RuntimeCache<DotNsAddresses> = new WeakMap();

/**
 * Constant, unlike the TLD cache which keys on the protocol registry address.
 * Nothing else selects the deployment: `gatewayApi` is required to describe the
 * same chain as `runtime`, and the walk derives every address from there.
 */
const WALK_KEY = "discovered";

const networkCache: RuntimeCache<Environment> = new WeakMap();
const NETWORK_KEY = "network";

/** Reads `System.BlockHash(0)`, the genesis hash. Structural because `ContractRuntime` does not declare it. */
type GenesisQueryApi = {
    query: {
        System: {
            BlockHash: {
                getValue: (block: number) => Promise<{ asHex(): string } | string | undefined>;
            };
        };
    };
};

/**
 * The network whose Asset Hub the runtime is connected to, found by its genesis
 * hash. Fails when the runtime cannot read the genesis or no known network has it.
 */
async function readNetwork(runtime: ContractRuntime): Promise<Result<Environment, DotNsError>> {
    const unknown = (detail: string) =>
        err(
            new DotNsError(
                "UnknownNetwork",
                `dotNS has no pinned addresses for this chain: ${detail}. Pass the addresses, or addressSource: "discovered"`,
            ),
        );
    try {
        const blockHash = (runtime.api as unknown as Partial<GenesisQueryApi>).query?.System
            ?.BlockHash?.getValue;
        if (typeof blockHash !== "function")
            return unknown("the runtime cannot read System.BlockHash");
        const genesis = asHex(await blockHash(0));
        if (!genesis) return unknown("System.BlockHash(0) returned no hash");
        const network = environmentOfGenesis("AssetHub", genesis);
        return network ? ok(network) : unknown(`no known network has genesis ${genesis}`);
    } catch (cause) {
        return err(
            new DotNsError("RegistryCall", "reading the chain's genesis hash failed", { cause }),
        );
    }
}

/**
 * The addresses a call uses, with the caller's overrides on top: the pinned set
 * of the network the runtime is connected to, or the gateway walk's. Each read
 * is cached per runtime, so it costs one round trip per runtime.
 */
export async function resolveDotNsAddresses(
    opts: DotNsClientOptions,
): Promise<Result<DotNsAddresses, DotNsError>> {
    // Cache the walk or the network, not the merged set: two callers differing
    // only in their overrides must share one read and still each get their own result.
    if (opts.addressSource !== "discovered") {
        // A caller that passes every address needs no network, so a chain that is
        // no known network's, such as a fork, still works.
        const overrideAddresses = withOverrides({} as DotNsAddresses, opts);
        if (Object.values(overrideAddresses).every((address) => address !== undefined)) {
            return ok(overrideAddresses);
        }
        const network = await cachedPerRuntime(networkCache, opts.runtime, NETWORK_KEY, () =>
            readNetwork(opts.runtime),
        );
        return network.ok ? ok(withOverrides(DOTNS_ADDRESSES[network.value], opts)) : network;
    }
    const walked = await cachedPerRuntime(walkCache, opts.runtime, WALK_KEY, () =>
        discoverDotNsAddresses(opts),
    );
    return walked.ok ? ok(withOverrides(walked.value, opts)) : walked;
}

const contentResolverCache: RuntimeCache<HexString | null> = new WeakMap();

/**
 * The deployment's content resolver, read once per runtime and protocol
 * registry from `protocolRegistry.get(bytes32("contentResolver"))` and cached:
 * it is set when the protocol registry initialises and has no setter.
 * `ok(null)` when the registry holds none, which is a deployment without text
 * records rather than a failure. `opts.contentResolverAddress` skips the read;
 * the zero address there is `ok(null)` too, as it is on chain.
 *
 * Read from the chain rather than pinned: a text record lives on this contract
 * whatever resolver the name itself points at.
 */
export async function resolveDotNsContentResolver(
    opts: DotNsClientOptions,
): Promise<Result<HexString | null, DotNsError>> {
    const supplied = opts.contentResolverAddress;
    if (supplied) return ok(isZero(supplied) ? null : supplied);
    const addresses = await resolveDotNsAddresses(opts);
    if (!addresses.ok) return addresses;
    const protocolRegistry = addresses.value.protocolRegistry;
    return cachedPerRuntime(contentResolverCache, opts.runtime, protocolRegistry, async () => {
        try {
            const registry = contractOf(
                opts.runtime,
                protocolRegistry,
                DOTNS_PROTOCOL_REGISTRY_ABI,
            );
            const res = await registry.get.query(DOTNS_CONTENT_RESOLVER_KEY, {
                origin: readOrigin(opts),
            });
            if (!res.success) return discoveryFailed("get(contentResolver) failed", res.value);
            const value = res.value;
            return ok(typeof value === "string" && !isZero(value) ? (value as HexString) : null);
        } catch (cause) {
            return discoveryFailed("contentResolver read failed", cause);
        }
    });
}

/**
 * Reads `DotnsGateway.DispatcherAddress`, the pallet storage the walk starts
 * from. Structural because `ContractRuntime` does not declare it.
 */
export type DotNsGatewayQueryApi = {
    query: {
        DotnsGateway: {
            DispatcherAddress: {
                getValue: () => Promise<{ asHex(): string } | string | undefined>;
            };
        };
    };
};

const discoveryFailed = (step: string, cause?: unknown) =>
    err(new DotNsError("AddressDiscovery", `dotNS address discovery failed: ${step}`, { cause }));

/**
 * `createContract` is generic over a typed ABI def; these minimal literal ABIs
 * are called by name via `.query()`, so the handle is untyped by construction.
 */
export function contractOf(runtime: ContractRuntime, address: HexString, abi: AbiEntry[]) {
    return createContract(runtime, address, abi as any) as any;
}

/**
 * Origin for a read. Passing the fallback explicitly rather than letting the
 * contracts layer substitute it keeps each query from logging a warning.
 */
export function readOrigin(opts: DotNsClientOptions): SS58String {
    return opts.origin ?? QUERY_FALLBACK_ORIGIN;
}

async function readAddress(
    contract: {
        [m: string]: { query: (o: object) => Promise<{ success: boolean; value: unknown }> };
    },
    method: string,
    origin: string,
): Promise<Result<HexString, DotNsError>> {
    const res = await contract[method].query({ origin });
    if (!res.success) return discoveryFailed(`${method}() failed`, res.value);
    return addressFrom(res.value, `${method}()`);
}

/**
 * The protocol registry of the PoP controller behind `stored`, the pallet's
 * `DispatcherAddress`. A controller answers `protocolRegistry()` itself. A
 * `RootGatewayDispatcher` reverts on it and names its controller through
 * `TARGET()`, so that hop is taken only after the revert. A failure of either
 * read that is not a revert is an error, as is an address answering neither.
 */
async function protocolRegistryBehind(
    runtime: ContractRuntime,
    stored: HexString,
    origin: string,
): Promise<Result<HexString, DotNsError>> {
    const direct = await contractOf(
        runtime,
        stored,
        DOTNS_POP_CONTROLLER_ABI,
    ).protocolRegistry.query({ origin });
    if (direct.success) return addressFrom(direct.value, "protocolRegistry()");
    if (!isRevert(direct.value)) return discoveryFailed("protocolRegistry() failed", direct.value);

    const target = await readAddress(
        contractOf(runtime, stored, DOTNS_ROOT_GATEWAY_DISPATCHER_ABI),
        "TARGET",
        origin,
    );
    if (!target.ok) return target;
    return readAddress(
        contractOf(runtime, target.value, DOTNS_POP_CONTROLLER_ABI),
        "protocolRegistry",
        origin,
    );
}

/** A revert: the contract ran and refused, as opposed to a dispatch failure. */
export function isRevert(value: unknown): boolean {
    return (
        typeof value === "object" &&
        value !== null &&
        (value as { type?: unknown }).type === "ContractRevertedWithPayload"
    );
}

function addressFrom(value: unknown, read: string): Result<HexString, DotNsError> {
    if (typeof value !== "string" || isZero(value)) {
        return discoveryFailed(`${read} returned no address`);
    }
    return ok(value as HexString);
}

/** PAPI hands back fixed-size bytes, such as an H160, as a wrapper or a hex string depending on the major. */
function asHex(value: unknown): HexString | null {
    if (typeof value === "string") return value as HexString;
    if (value && typeof (value as { asHex?: unknown }).asHex === "function") {
        return (value as { asHex(): string }).asHex() as HexString;
    }
    return null;
}

function gatewayOf(opts: DotNsClientOptions): DotNsGatewayQueryApi | null {
    if (opts.gatewayApi) return opts.gatewayApi;
    const api = opts.runtime?.api as unknown as Partial<DotNsGatewayQueryApi> | undefined;
    const getValue = api?.query?.DotnsGateway?.DispatcherAddress?.getValue;
    return typeof getValue === "function" ? (api as DotNsGatewayQueryApi) : null;
}

/**
 * Locate the live deployment from chain state, trusting nothing pinned here.
 *
 * Pallet -> `popController.protocolRegistry()` -> `get(key)` per role. The
 * pallet stores the PoP controller itself, or a `RootGatewayDispatcher` whose
 * `TARGET()` is that controller, and {@link protocolRegistryBehind} tells them apart.
 * These steps are sequential because each answer is the next call's address;
 * the role reads are not, so they go together.
 *
 * A failed or zero read is always an error: falling back to the pinned table
 * would recreate the situation this exists to detect, and hide it better.
 */
export async function discoverDotNsAddresses(
    opts: DotNsClientOptions,
): Promise<Result<DotNsAddresses, DotNsError>> {
    try {
        const gateway = gatewayOf(opts);
        if (!gateway) {
            return discoveryFailed(
                "no DotnsGateway.DispatcherAddress storage on this runtime; pass opts.gatewayApi",
            );
        }
        const dispatcher = asHex(await gateway.query.DotnsGateway.DispatcherAddress.getValue());
        if (!dispatcher || isZero(dispatcher)) {
            return discoveryFailed("DotnsGateway.DispatcherAddress is unset");
        }

        const origin = readOrigin(opts);
        const protocolRegistry = await protocolRegistryBehind(opts.runtime, dispatcher, origin);
        if (!protocolRegistry.ok) return protocolRegistry;

        const registry = contractOf(
            opts.runtime,
            protocolRegistry.value,
            DOTNS_PROTOCOL_REGISTRY_ABI,
        );
        const roles = Object.entries(DOTNS_REGISTRY_KEYS) as [
            keyof typeof DOTNS_REGISTRY_KEYS,
            HexString,
        ][];
        // Not readAddress: that calls the method with no arguments, and these
        // need the role name in the error rather than the method name, since
        // every one of them is the same `get`.
        const found = await Promise.all(
            roles.map(async ([role, key]) => {
                const res = await registry.get.query(key, { origin });
                if (!res.success) return discoveryFailed(`get(${role}) failed`, res.value);
                const value = res.value;
                // A wrong key is not an error on chain: it returns address(0),
                // so the role name is the only clue the caller gets.
                if (typeof value !== "string" || isZero(value)) {
                    return discoveryFailed(`${role} is unset on the protocol registry`);
                }
                return ok([role, value as HexString] as const);
            }),
        );
        const failed = found.find((r) => !r.ok);
        if (failed && !failed.ok) return failed;

        const byRole = Object.fromEntries(found.flatMap((r) => (r.ok ? [r.value] : []))) as Omit<
            DotNsAddresses,
            "protocolRegistry"
        >;
        return ok({ ...byRole, protocolRegistry: protocolRegistry.value });
    } catch (cause) {
        return discoveryFailed("unexpected error", cause);
    }
}

/**
 * Walk the gateway and report every role whose live address differs from the
 * one this client would call. Meant for startup: it fails loudly once, rather
 * than making every later read pay for the check.
 */
export async function verifyDotNsAddresses(
    opts: DotNsClientOptions,
): Promise<Result<DotNsAddresses, DotNsError>> {
    // Through the cache, so verifying at startup and then using the client is
    // one walk rather than two.
    const discovered = await cachedPerRuntime(walkCache, opts.runtime, WALK_KEY, () =>
        discoverDotNsAddresses(opts),
    );
    if (!discovered.ok) return discovered;

    // Compare what this client actually calls, which is the pinned table or the
    // walk depending on the source, with the caller's overrides on top either
    // way. A discovered client can still drift, through an override that
    // disagrees with the chain; it is only the pinned base that cannot apply.
    const resolution = await resolveDotNsAddresses(opts);
    if (!resolution.ok) return resolution;
    const inUse = resolution.value;
    const drift = (Object.keys(inUse) as (keyof DotNsAddresses)[])
        .filter((role) => !sameAddress(inUse[role], discovered.value[role]))
        .map((role) => `${role}: using ${inUse[role]}, chain says ${discovered.value[role]}`);

    return drift.length
        ? err(
              new DotNsError(
                  "AddressMismatch",
                  `dotNS addresses disagree with the deployment — ${drift.join("; ")}`,
              ),
          )
        : ok(inUse);
}
