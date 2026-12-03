// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { ChainDefinition } from "polkadot-api";
import { createLogger } from "@parity/product-sdk-logger";
import { getHostChainInfo } from "@parity/product-sdk-host";
import type { HostChainDiscovery } from "@parity/product-sdk-host";
import {
    ENVIRONMENTS,
    environmentOfGenesis,
    STACK_GENESIS,
} from "@parity/product-sdk-descriptors/stacks";
import { createChainClient } from "./clients.js";
import { CHAIN_IDENTIFIERS } from "./chain-names.js";
import { EnvironmentMismatchError, GenesisMismatchError } from "./errors.js";
import type { ChainClient } from "./types.js";

const log = createLogger("chain-client");

// Type-only imports — erased at compile time, zero bundle cost.
// These give us per-chain TypedApi types without importing runtime descriptor data.
// Every environment ships its own descriptor for each chain (asset hub, bulletin,
// individuality) so that genesis hashes and metadata reflect the live chain
// instance the consumer connects to.
import type { polkadot_asset_hub as PolkadotAssetHubDef } from "@parity/product-sdk-descriptors/polkadot-asset-hub";
import type { polkadot_bulletin as PolkadotBulletinDef } from "@parity/product-sdk-descriptors/polkadot-bulletin";
import type { polkadot_individuality as PolkadotIndividualityDef } from "@parity/product-sdk-descriptors/polkadot-individuality";
import type { paseo_asset_hub as PaseoAssetHubDef } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import type { paseo_bulletin as PaseoBulletinDef } from "@parity/product-sdk-descriptors/paseo-bulletin";
import type { paseo_individuality as PaseoIndividualityDef } from "@parity/product-sdk-descriptors/paseo-individuality";
import type { previewnet_asset_hub as PreviewnetAssetHubDef } from "@parity/product-sdk-descriptors/previewnet-asset-hub";
import type { previewnet_bulletin as PreviewnetBulletinDef } from "@parity/product-sdk-descriptors/previewnet-bulletin";
import type { previewnet_individuality as PreviewnetIndividualityDef } from "@parity/product-sdk-descriptors/previewnet-individuality";
import type { devnet_asset_hub as DevnetAssetHubDef } from "@parity/product-sdk-descriptors/devnet-asset-hub";
import type { devnet_bulletin as DevnetBulletinDef } from "@parity/product-sdk-descriptors/devnet-bulletin";
import type { devnet_individuality as DevnetIndividualityDef } from "@parity/product-sdk-descriptors/devnet-individuality";

/**
 * Known network environment with built-in descriptors.
 *
 * - `"polkadot"` — the production network. Its Individuality chain does not run
 *   the testnet-only pallets (`Game`, `Score`, `Airdrop`, `PeopleAirdrops`,
 *   `ProofOfInk`), and its typed API leaves them out.
 * - `"paseo"` — the Paseo **Next v2** deployment
 * - `"previewnet"` — a zombienet deployment running a Paseo runtime, kept a step
 *   ahead of paseo-next-v2 so products can build against upcoming runtime changes
 *   early.
 * - `"devnet"` — the public "products devnet" on the Paseo **testnet** system
 *   chains, community-run by the
 *   Polkadot Community Foundation.
 */
export type Environment = (typeof ENVIRONMENTS)[number];

/** Per-environment descriptor types for each chain in the preset. */
type PresetDescriptors = {
    polkadot: {
        assetHub: typeof PolkadotAssetHubDef;
        bulletin: typeof PolkadotBulletinDef;
        individuality: typeof PolkadotIndividualityDef;
    };
    paseo: {
        assetHub: typeof PaseoAssetHubDef;
        bulletin: typeof PaseoBulletinDef;
        individuality: typeof PaseoIndividualityDef;
    };
    previewnet: {
        assetHub: typeof PreviewnetAssetHubDef;
        bulletin: typeof PreviewnetBulletinDef;
        individuality: typeof PreviewnetIndividualityDef;
    };
    devnet: {
        assetHub: typeof DevnetAssetHubDef;
        bulletin: typeof DevnetBulletinDef;
        individuality: typeof DevnetIndividualityDef;
    };
};

/**
 * What the zero-argument {@link getChainAPI} returns: the host picks the
 * environment, so only what every environment has type-checks.
 */
export type AnyPresetClient = { [E in Environment]: ChainClient<PresetChains<E>> }[Environment];

/** The chain shape returned by {@link getChainAPI} for a given environment. */
export type PresetChains<E extends Environment> = PresetDescriptors[E];

/**
 * Lazy-load descriptors for a specific environment.
 *
 * Every chain (asset hub, bulletin, individuality) ships a per-environment
 * descriptor so that genesis hashes and metadata reflect the live chain
 * instance the consumer connects to. Dynamic imports are code-split per
 * environment, so a consumer using one environment doesn't bundle the others.
 */
const loadDescriptors: { [E in Environment]: () => Promise<PresetDescriptors[E]> } = {
    polkadot: async () => {
        const [assetHub, bulletin, individuality] = await Promise.all([
            import("@parity/product-sdk-descriptors/polkadot-asset-hub"),
            import("@parity/product-sdk-descriptors/polkadot-bulletin"),
            import("@parity/product-sdk-descriptors/polkadot-individuality"),
        ]);
        return {
            assetHub: assetHub.polkadot_asset_hub,
            bulletin: bulletin.polkadot_bulletin,
            individuality: individuality.polkadot_individuality,
        };
    },
    paseo: async () => {
        const [assetHub, bulletin, individuality] = await Promise.all([
            import("@parity/product-sdk-descriptors/paseo-asset-hub"),
            import("@parity/product-sdk-descriptors/paseo-bulletin"),
            import("@parity/product-sdk-descriptors/paseo-individuality"),
        ]);
        return {
            assetHub: assetHub.paseo_asset_hub,
            bulletin: bulletin.paseo_bulletin,
            individuality: individuality.paseo_individuality,
        };
    },
    previewnet: async () => {
        const [assetHub, bulletin, individuality] = await Promise.all([
            import("@parity/product-sdk-descriptors/previewnet-asset-hub"),
            import("@parity/product-sdk-descriptors/previewnet-bulletin"),
            import("@parity/product-sdk-descriptors/previewnet-individuality"),
        ]);
        return {
            assetHub: assetHub.previewnet_asset_hub,
            bulletin: bulletin.previewnet_bulletin,
            individuality: individuality.previewnet_individuality,
        };
    },
    devnet: async () => {
        const [assetHub, bulletin, individuality] = await Promise.all([
            import("@parity/product-sdk-descriptors/devnet-asset-hub"),
            import("@parity/product-sdk-descriptors/devnet-bulletin"),
            import("@parity/product-sdk-descriptors/devnet-individuality"),
        ]);
        return {
            assetHub: assetHub.devnet_asset_hub,
            bulletin: bulletin.devnet_bulletin,
            individuality: individuality.devnet_individuality,
        };
    },
};

/**
 * Pick the effective environment: the one whose signed stack lists the
 * discovered asset hub genesis hash. Hosts mint their own network ids, so
 * matching is by genesis, never by network string.
 */
function resolveEnvironment(
    env: Environment | undefined,
    discovery: HostChainDiscovery | null,
): Environment {
    if (discovery === null) {
        if (!env) {
            throw new Error(
                'getChainAPI: the host did not report a usable network via chain discovery; pass an explicit environment, e.g. getChainAPI("paseo").',
            );
        }
        return env;
    }
    const hostAssetHub = discovery.chains.AssetHub;
    const hostEnvironment = hostAssetHub
        ? environmentOfGenesis("AssetHub", hostAssetHub)
        : undefined;
    if (env) {
        if (hostEnvironment && hostEnvironment !== env)
            throw new EnvironmentMismatchError(env, discovery.network);
        // No match means the host's asset hub is unknown. Descriptor
        // validation below reports that as a genesis mismatch.
        return env;
    }
    if (!hostEnvironment) {
        throw new Error(
            `getChainAPI: no bundled descriptors match the host's chains (network "${discovery.network}"); pass an explicit environment.`,
        );
    }
    return hostEnvironment;
}

/**
 * Cross-check each bundled descriptor against the host's resolved chains.
 * Identifiers the host refused are absent from the discovery result and are
 * left to the existing deferred ChainNotSupportedError path.
 *
 * Only the asset hub is fatal: it anchors the environment, so a mismatch there
 * means the whole bundle is the wrong one. The other chains are re-genesised
 * individually (paseo individuality has been, with the asset hub untouched), and
 * failing the call would take the chains that do match down with them. Those
 * warn here and `createChainClient` hands back an api that throws
 * `ChainNotSupportedError` on use, which is the same treatment any chain the
 * host cannot serve already gets.
 */
function validateDescriptorGenesis(
    descriptors: Record<keyof typeof CHAIN_IDENTIFIERS, ChainDefinition>,
    discovery: HostChainDiscovery,
): void {
    for (const [key, identifier] of Object.entries(CHAIN_IDENTIFIERS)) {
        const hostGenesis = discovery.chains[identifier];
        const genesis = descriptors[key as keyof typeof CHAIN_IDENTIFIERS]?.genesis;
        if (!hostGenesis || !genesis) continue;
        if (genesis.toLowerCase() === hostGenesis.toLowerCase()) continue;
        if (key === "assetHub") throw new GenesisMismatchError(key, genesis, hostGenesis);
        log.warn(
            `Bundled "${key}" descriptor expects genesis ${genesis} but the host serves ${hostGenesis}; that chain will throw on use. Update @parity/product-sdk-descriptors.`,
        );
    }
}

/**
 * Get a chain client for a known environment with built-in descriptors.
 *
 * This is the **zero-config** path — no need to import descriptors or specify
 * endpoints. For custom chains or BYOD descriptors, use
 * {@link createChainClient} instead.
 *
 * Returns the same {@link ChainClient} type as `createChainClient`, with
 * `assetHub`, `bulletin`, and `individuality` chain keys.
 *
 * When called with no argument, the environment is derived from the host via
 * chain discovery. This is the recommended mode inside a container. The client
 * is typed as {@link AnyPresetClient}, so a read only some networks run, such as
 * `Game`, needs an explicit environment. It needs a host that serves discovery:
 * outside a container, or on a host that predates it, the zero-arg form throws.
 *
 * An explicit environment that disagrees with the host's network throws
 * {@link EnvironmentMismatchError}. A bundled asset hub descriptor whose
 * genesis hash disagrees with the host throws {@link GenesisMismatchError},
 * since it anchors the environment; a mismatch on bulletin or individuality
 * warns and leaves that one chain throwing on use. Hosts that predate
 * discovery skip validation entirely.
 *
 * @example
 * Let the host decide, the recommended path inside a container:
 * ```ts
 * import { getChainAPI } from "@parity/product-sdk-chain-client";
 *
 * const client = await getChainAPI();
 * const account = await client.assetHub.query.System.Account.getValue(addr);
 * client.destroy();
 * ```
 *
 * @example
 * Pin the environment explicitly:
 * ```ts
 * import { getChainAPI } from "@parity/product-sdk-chain-client";
 *
 * const client = await getChainAPI("paseo");
 *
 * // Fully typed — no descriptor imports needed
 * const account = await client.assetHub.query.System.Account.getValue(addr);
 * const fee = await client.bulletin.query.TransactionStorage.ByteFee.getValue();
 *
 * // Raw client for advanced use (e.g., a ContractRuntime for pallet-revive contracts)
 * import { createContractRuntimeFromClient } from "@parity/product-sdk-contracts";
 * import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
 * const runtime = createContractRuntimeFromClient(client.raw.assetHub, paseo_asset_hub);
 *
 * client.destroy();
 * ```
 */
export async function getChainAPI(): Promise<AnyPresetClient>;
export async function getChainAPI<E extends Environment>(
    env: E,
): Promise<ChainClient<PresetChains<E>>>;
export async function getChainAPI(envArg?: Environment): Promise<any> {
    // "Relay" is not probed because there is no relay preset descriptor.
    const discovery = await getHostChainInfo(Object.values(CHAIN_IDENTIFIERS));
    const env = resolveEnvironment(envArg, discovery);
    const descriptors = await loadDescriptors[env]();
    if (discovery) validateDescriptorGenesis(descriptors, discovery);

    return createChainClient({
        chains: {
            assetHub: descriptors.assetHub,
            bulletin: descriptors.bulletin,
            individuality: descriptors.individuality,
        },
    });
}

if (import.meta.vitest) {
    const { test, expect, beforeEach, vi } = import.meta.vitest;
    const { destroyAll } = await import("./clients.js");
    const { EnvironmentMismatchError, GenesisMismatchError } = await import("./errors.js");

    const GENESIS = {
        polkadot_asset_hub: STACK_GENESIS.polkadot.AssetHub,
        paseo_asset_hub: STACK_GENESIS.paseo.AssetHub,
        paseo_bulletin: STACK_GENESIS.paseo.Bulletin,
        paseo_individuality: STACK_GENESIS.paseo.People,
    } as const;

    beforeEach(() => {
        destroyAll();
        discoveryState.discovery = null;
    });

    // --- loadDescriptors ---

    test("loadDescriptors returns each environment's own chains", async () => {
        for (const env of ENVIRONMENTS) {
            const descriptors = await loadDescriptors[env]();
            expect({
                env,
                assetHub: descriptors.assetHub.genesis,
                bulletin: descriptors.bulletin.genesis,
                individuality: descriptors.individuality.genesis,
            }).toEqual({
                env,
                assetHub: STACK_GENESIS[env].AssetHub,
                bulletin: STACK_GENESIS[env].Bulletin,
                individuality: STACK_GENESIS[env].People,
            });
        }
    });

    // --- chain discovery ---

    // Partial mocks: getHostChainInfo is driven by test state; createChainClient
    // is captured so success paths don't dial a real host. All other exports stay real.
    const discoveryState = vi.hoisted(() => ({
        discovery: null as null | {
            network: string;
            chains: Partial<Record<string, string>>;
        },
        createChainClientCalls: [] as unknown[],
    }));

    vi.mock("@parity/product-sdk-host", async (importOriginal) => ({
        ...(await importOriginal<typeof import("@parity/product-sdk-host")>()),
        getHostChainInfo: async () => discoveryState.discovery,
    }));

    vi.mock("./clients.js", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./clients.js")>()),
        createChainClient: async (config: unknown) => {
            discoveryState.createChainClientCalls.push(config);
            return { fake: true };
        },
    }));

    // The network id is deliberately dotli's spelling, not "paseo". Derivation
    // must work from the genesis hashes alone.
    const HOST_PASEO = {
        network: "paseo-next-v2",
        chains: {
            AssetHub: GENESIS.paseo_asset_hub,
            Bulletin: GENESIS.paseo_bulletin,
            People: GENESIS.paseo_individuality,
        },
    };

    test("legacy host + no env throws a clear error", async () => {
        discoveryState.discovery = null;
        await expect(getChainAPI()).rejects.toThrow(/pass an explicit environment/);
    });

    test("legacy host + explicit env behaves as today", async () => {
        discoveryState.discovery = null;
        discoveryState.createChainClientCalls = [];
        await getChainAPI("paseo");
        expect(discoveryState.createChainClientCalls.length).toBe(1);
    });

    test("derives the environment from the discovered asset hub genesis", async () => {
        discoveryState.discovery = HOST_PASEO;
        discoveryState.createChainClientCalls = [];
        await getChainAPI();
        const config = discoveryState.createChainClientCalls[0] as {
            chains: Record<string, { genesis?: string }>;
        };
        expect(config.chains.assetHub.genesis).toBe(GENESIS.paseo_asset_hub);
    });

    test("explicit env mismatching the host's chains throws EnvironmentMismatchError", async () => {
        discoveryState.discovery = HOST_PASEO;
        const error = await getChainAPI("devnet").catch((e) => e);
        expect(error).toBeInstanceOf(EnvironmentMismatchError);
        expect(error.requested).toBe("devnet");
        expect(error.hostNetwork).toBe("paseo-next-v2");
    });

    test("no matching bundle + no env throws naming the host network", async () => {
        discoveryState.discovery = { network: "westend", chains: {} };
        await expect(getChainAPI()).rejects.toThrow(/no bundled descriptors match.*"westend"/);
    });

    test("descriptor genesis disagreeing with the host throws GenesisMismatchError", async () => {
        discoveryState.discovery = {
            network: "paseo",
            chains: { AssetHub: "0xdeadbeef" },
        };
        const error = await getChainAPI("paseo").catch((e) => e);
        expect(error).toBeInstanceOf(GenesisMismatchError);
        expect(error.chain).toBe("assetHub");
        expect(error.hostGenesis).toBe("0xdeadbeef");
    });

    test("a non-anchor genesis mismatch warns and keeps the other chains usable", async () => {
        // paseo individuality has been re-genesised on its own before, with the
        // asset hub untouched (descriptors 0.5.1). Failing the whole call would
        // take asset hub and bulletin down with it.
        discoveryState.discovery = {
            network: "paseo",
            chains: {
                AssetHub: GENESIS.paseo_asset_hub,
                Bulletin: GENESIS.paseo_bulletin,
                People: "0xstale",
            },
        };
        discoveryState.createChainClientCalls = [];
        await getChainAPI("paseo");
        expect(discoveryState.createChainClientCalls.length).toBe(1);
    });

    test("identifiers the host refuses skip validation", async () => {
        discoveryState.discovery = {
            network: "paseo",
            chains: { AssetHub: GENESIS.paseo_asset_hub },
        };
        discoveryState.createChainClientCalls = [];
        await getChainAPI("paseo");
        expect(discoveryState.createChainClientCalls.length).toBe(1);
    });

    test("derives polkadot from its asset hub genesis", async () => {
        discoveryState.discovery = {
            network: "polkadot",
            chains: { AssetHub: GENESIS.polkadot_asset_hub },
        };
        discoveryState.createChainClientCalls = [];
        await getChainAPI();
        const config = discoveryState.createChainClientCalls[0] as {
            chains: Record<string, { genesis?: string }>;
        };
        expect(config.chains.individuality.genesis).toBe(STACK_GENESIS.polkadot.People);
    });
}
