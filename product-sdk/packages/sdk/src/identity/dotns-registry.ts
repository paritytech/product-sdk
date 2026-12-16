// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * dotNS registry reads and writes.
 *
 * dotNS is an ENS-style system on Asset Hub: a `DotnsRegistry` maps a node
 * (namehash) to a resolver + owner, a `DotnsResolver` maps a node to an
 * address, and a `DotnsReverseResolver` maps an account back to its name. All
 * are Revive contracts, reached via `@parity/product-sdk-contracts`'
 * `createContract(...).<method>.query(...)`. Contract source:
 * https://github.com/paritytech/dotns
 *
 * **Names are rooted at the network's TLD, which is per deployment.** It is
 * fixed when `DotnsProtocolRegistry.initialize` runs, has no setter, and is
 * published as `tld()`. `.dot` on Polkadot and devnet, `.paseo` on Paseo Asset
 * Hub Next V2, `.testnet` on previewnet, and operators can choose others. Every entry point that hashes a
 * name therefore asks the chain first, through {@link resolveTld}, and callers
 * can supply `opts.tld` to skip the read. Hashing under the wrong root returns a
 * node the chain never wrote to, so the failure looks exactly like an
 * unregistered name — which is why nothing here assumes a root.
 *
 * **A node's resolver pointer is not necessarily a forward resolver.** The
 * deployment has several — forward, reverse, content, PoP — and only the forward
 * one answers `addressOf`. `resolveDotNs` therefore calls it only when the
 * pointer *is* the forward resolver, and reports every other pointer as
 * "registered, no forward record". The content resolver is the common case for a
 * product name.
 *
 * A rule this module holds to throughout: **a failed read must never become a
 * plausible value.** The two deliberate exceptions are documented on
 * {@link resolveTld}, where a missing getter identifies a deployment whose TLD
 * could only have been `.dot`, and on `grantLeavesNameOpen`, where a missing
 * `granteeOfNode` identifies a release without grants.
 *
 * Reads (`resolveDotNs` / `reverseDotNs` / `isDotNsAvailable`) query chain.
 * Writes return prepared calls the caller submits with their own signer:
 * `setDotNsRecord` (the resolver pointer, when it needs moving, plus the
 * record) and `prepareDotNsRegistration` (the commit call plus a thunk for the
 * register call, which cannot be built until the commitment is on chain).
 *
 * Note: this deployment has no name-expiry concept (the registrar exposes no
 * expiry getter), so `DotNsRecord.expiresAt` is always omitted.
 */
import { err, ok, type Result } from "@parity/result";
import type { AbiEntry, BatchableCall, ContractRuntime } from "@parity/product-sdk-contracts";
import { bytesToHex, randomBytes } from "@parity/product-sdk-crypto";
import { ss58ToH160 } from "@parity/product-sdk-address";
import { createLogger } from "@parity/product-sdk-logger";
import type { SS58String } from "polkadot-api";
import {
    DOTNS_NAME_WHITELIST_ABI,
    DOTNS_POP_RULES_ABI,
    DOTNS_PROTOCOL_REGISTRY_ABI,
    DOTNS_REGISTRAR_CONTROLLER_ABI,
    DOTNS_REGISTRY_ABI,
    DOTNS_RESOLVER_ABI,
    DOTNS_RESOLVER_WRITE_ABI,
    DOTNS_REVERSE_RESOLVER_ABI,
    DOTNS_ADDRESSES,
    POP_STATUS,
} from "./dotns-abis.js";
import { DotNsError } from "./dotns-errors.js";
import {
    DOTNS_NAME_WHITELIST_KEY,
    type DotNsAddresses,
    type DotNsGatewayQueryApi,
    type RuntimeCache,
    cachedPerRuntime,
    contractOf,
    isRevert,
    isZero,
    readOrigin,
    resolveDotNsAddresses,
    sameAddress,
} from "./dotns-addresses.js";
import { isResolvableDotNsName, isValidDotNsName, normalizeDotNsName } from "./dotns.js";
import {
    DOT_TLD,
    dotNsTld,
    type DotNsTld,
    isConsistentDotNsTld,
    namehash,
    stripSuffix,
} from "./dotns-namehash.js";
import type { DotNsRecord } from "./types.js";

const log = createLogger("identity:dotns");

type HexString = `0x${string}`;

/** Shared inputs for a dotNS registry call. */
export interface DotNsClientOptions {
    /** A contract runtime for the chain hosting dotNS (Asset Hub). */
    runtime: ContractRuntime;
    /**
     * SS58 account that will submit the prepared calls.
     *
     * Required by the write helpers, which dry-run against it: `setAddress` and
     * `setResolver` are owner-gated, so a dry-run from anyone else reverts.
     * Optional for reads, which fall back to the pallet-revive query account.
     *
     * Must be SS58, not the account's H160. pallet-revive derives `msg.sender`
     * from it; convert with `h160ToSs58` from `@parity/product-sdk-address`.
     */
    origin?: SS58String;
    /** `DotnsRegistry` address. Defaults to the one of the address source. */
    registryAddress?: HexString;
    /** `DotnsReverseResolver` address. Defaults to the one of the address source. */
    reverseResolverAddress?: HexString;
    /** `DotnsResolver` address (writes: setDotNsRecord). Defaults to the one of the address source. */
    resolverAddress?: HexString;
    /**
     * `DotnsContentResolver` address, the resolver holding text records. Not
     * pinned: by default it is read from the protocol registry once per runtime
     * (see `resolveDotNsContentResolver`). Supply it to skip that read.
     */
    contentResolverAddress?: HexString;
    /** `DotnsRegistrarController` address (registration). Defaults to the one of the address source. */
    registrarControllerAddress?: HexString;
    /** `PopRules` address (registration price). Defaults to the one of the address source. */
    popRulesAddress?: HexString;
    /**
     * `DotnsProtocolRegistry` address, the contract holding this network's TLD.
     * Defaults to the one of the address source.
     */
    protocolRegistryAddress?: HexString;
    /**
     * Where the addresses come from. `"pinned"` (the default) uses the
     * {@link DOTNS_ADDRESSES} set of the network whose Asset Hub `runtime` is
     * connected to, found by its genesis hash, and fails with `UnknownNetwork`
     * on any other chain; `"discovered"` walks the gateway on the chain
     * `runtime` points at, so nothing is trusted from this bundle.
     *
     * Pinned is the default because it costs one genesis read per runtime,
     * where a walk costs three round trips on the first call, or five on a network
     * whose pallet still stores a dispatcher. Discovery is the honest choice
     * once a deployment has moved, and its trust root is
     * `DotnsGateway.DispatcherAddress` — a governance-set value on the chain the
     * caller already trusts for every name read. Per-field address overrides win
     * over either source.
     *
     * Discovery also selects the address `setDotNsRecord` and
     * `prepareDotNsRegistration` build calls against, so it decides where a
     * signed transaction goes, not only where a read comes from. A pinned
     * address constrains that destination even against a hostile RPC; a
     * discovered one does not. Use {@link verifyDotNsAddresses} at startup if
     * that matters.
     */
    addressSource?: "pinned" | "discovered";
    /**
     * Typed API for the chain hosting the `DotnsGateway` pallet, needed only by
     * `"discovered"`.
     *
     * Optional because `runtime.api` is usually the same chain and is used when
     * it carries the pallet. `ContractRuntime` does not declare that storage, so
     * it is probed rather than assumed; on a chain without the pallet, discovery
     * fails with `AddressDiscovery` instead of throwing.
     */
    gatewayApi?: DotNsGatewayQueryApi;
    /**
     * The deployment's TLD, when you already know it.
     *
     * Omit it and the client reads `protocolRegistry.tld()` once per runtime and
     * caches it, which is the correct default: the TLD is per network and only
     * the chain knows which one is in play. Supply it to skip the read for
     * offline or test use, or to pin a deployment deliberately. Build it with
     * `dotNsTld(".paseo")` rather than by hand — a suffix paired with the wrong
     * node is rejected, because that pairing is the defect this option could
     * otherwise reintroduce.
     */
    tld?: DotNsTld;
}

/**
 * The origin a write runs as, and its H160: the `msg.sender` pallet-revive
 * derives from it, which an authorization check compares against. Every dotNS
 * write is owner-gated, so a missing origin is `MissingOrigin` rather than a
 * dry-run from the fallback account that reverts and reads as a contract
 * problem, and one `ss58ToH160` cannot decode is `InvalidOrigin` rather than
 * a throw out of a function that promises a `Result`. `fn` names the caller
 * in the message.
 *
 * @internal Shared by the identity and profile writes; not on the barrel.
 */
export function requireWriteOrigin(
    opts: DotNsClientOptions,
    fn: string,
): Result<{ origin: SS58String; h160: HexString }, DotNsError> {
    const origin = opts.origin;
    if (!origin) return err(new DotNsError("MissingOrigin", `${fn} needs opts.origin (SS58)`));
    try {
        return ok({ origin, h160: ss58ToH160(origin) });
    } catch (cause) {
        return err(
            new DotNsError("InvalidOrigin", `opts.origin is not a valid SS58 address: ${origin}`, {
                cause,
            }),
        );
    }
}

/** Arguments for {@link prepareDotNsRegistration}. */
export interface RegisterDotNsArgs {
    /** The name to register, e.g. `"alice.paseo"` — or the bare label `"alice"`. */
    name: string;
    /**
     * The account that will own the registered name: an H160, `0x` and 20
     * bytes. Not SS58 — dotNS is a set of Revive contracts, and the registrar
     * takes the owner as an ABI `address`. Convert with `ss58ToH160` from
     * `@parity/product-sdk-address` if you hold a Substrate-shaped address.
     *
     * Typed `string` rather than `` `0x${string}` `` so callers need no cast,
     * which means the compiler will not catch an SS58 address here: it reaches
     * the contract and reverts on chain.
     */
    owner: string;
    /** Reserved-name registration (default `false`). */
    reserved?: boolean;
    /**
     * The most `register` may charge, in wei, the unit the contracts price in
     * (18 decimals, whatever the chain's native token has). It is bound into
     * the commitment, so it cannot change between the two transactions.
     * Defaults to the price quoted when the registration is prepared. A value
     * below that price fails with `PriceExceedsMax`.
     */
    maxPrice?: bigint;
}

/** Arguments for {@link setDotNsRecord}. */
export interface SetRecordArgs {
    /** The name whose resolver record is being set. */
    name: string;
    /**
     * The address the name should resolve to: an H160, `0x` and 20 bytes. It is
     * written straight into `resolver.setAddress` as an ABI `address`, so SS58
     * is not accepted — convert with `ss58ToH160` from
     * `@parity/product-sdk-address` first. Unenforced by the type, as with
     * {@link RegisterDotNsArgs.owner}.
     */
    address: string;
}

// ── The deployment's TLD ─────────────────────────────────────────────
//
// Every node hash is rooted at the network's TLD, which is fixed when
// `DotnsProtocolRegistry.initialize` runs and has no setter. Read it once per
// (runtime, protocol registry) and cache it: it cannot change under us.

/**
 * Cached TLD per runtime, then per protocol-registry address. Keyed on the
 * address as well because it is overridable, and one runtime pointed at two
 * registries has two TLDs.
 */
const tldCache: RuntimeCache<DotNsTld> = new WeakMap();

/** An empty-payload revert: the contract ran and refused, telling us nothing. */
function isEmptyRevert(value: unknown): boolean {
    return isRevert(value) && (value as { data?: unknown }).data === "0x";
}

/**
 * The TLD every name on this deployment is rooted at.
 *
 * Asks `protocolRegistry.tld()` and derives the node from the suffix, which is
 * exactly what `initialize` did — so `tldNode()` is only ever a cross-check, and
 * one read answers the question.
 *
 * Three outcomes, and the middle one is a deliberate exception to this module's
 * rule that a failed read must never become a plausible value:
 *
 *   - the getter answers with a usable suffix → that TLD;
 *   - the getter **reverts with an empty payload** → `DOT_TLD`, with a warning.
 *     That signature means the function does not exist, which dates the
 *     deployment before `dotns` `b4096968` ("make the TLD network-configurable
 *     via the protocol registry"). Before that commit the TLD was a
 *     compile-time constant and `.dot` was the only value it could hold, so
 *     this is the one case where the fallback is provably right rather than
 *     merely plausible. No live deployment is known to still take this
 *     branch;
 *   - anything else → `err`. A dispatch failure, a revert carrying a reason, an
 *     undecodable answer, or a TLD we cannot use.
 *
 * That last case includes a getter that *succeeds* with an unusable value. The
 * registry is `UUPSUpgradeable` with no reinitializer, so a pre-`b4096968` proxy
 * upgraded to current contracts without a migration reports `_tld` as `""` and
 * `_tldNode` as zero — both getters succeed and hand back the plain ENS root,
 * which would silently reroot every name. {@link isConsistentDotNsTld} is what
 * catches it.
 *
 * @internal Exposed for unit testing; consumers reach it through the entry points.
 */
export async function resolveTld(opts: DotNsClientOptions): Promise<Result<DotNsTld, DotNsError>> {
    if (opts.tld) {
        // A caller-supplied pair gets the same consistency check as a chain read:
        // `.paseo` carrying `DOT_NODE` is the original bug via the override path.
        return isConsistentDotNsTld(opts.tld)
            ? ok(opts.tld)
            : err(
                  new DotNsError(
                      "InvalidTld",
                      `opts.tld is inconsistent: "${opts.tld.suffix}" does not hash to ${opts.tld.node}`,
                  ),
              );
    }

    const addresses = await resolveDotNsAddresses(opts);
    if (!addresses.ok) return addresses;
    const address = addresses.value.protocolRegistry;
    return cachedPerRuntime(tldCache, opts.runtime, address, () => readTld(opts, address));
}

async function readTld(
    opts: DotNsClientOptions,
    address: HexString,
): Promise<Result<DotNsTld, DotNsError>> {
    try {
        const registry = contractOf(opts.runtime, address, DOTNS_PROTOCOL_REGISTRY_ABI);
        const origin = readOrigin(opts);
        const suffixRes = await registry.tld.query({ origin });

        if (!suffixRes.success) {
            if (isEmptyRevert(suffixRes.value)) {
                log.warn(
                    "dotNS protocol registry has no tld() getter; treating this as a " +
                        "pre-b4096968 deployment, whose TLD was the compile-time .dot",
                    { protocolRegistry: address },
                );
                return ok(DOT_TLD);
            }
            return err(
                new DotNsError("RegistryCall", "protocolRegistry.tld call failed", {
                    cause: suffixRes.value,
                }),
            );
        }

        const suffix = suffixRes.value as string;
        const tld = dotNsTld(suffix);
        if (!isConsistentDotNsTld(tld)) {
            return err(
                new DotNsError(
                    "InvalidTld",
                    `protocolRegistry.tld returned an unusable TLD: ${JSON.stringify(suffix)}`,
                ),
            );
        }

        // Cross-check, not the source. A disagreement means the deployment's
        // stored node was not derived from its stored label, which no
        // `initialize` can produce — so trust neither value.
        //
        // Only a well-formed node counts as a disagreement. A revert (the getter
        // is absent) or an unreadable answer means the cross-check did not run,
        // which is not evidence against a suffix that already derived cleanly.
        const nodeRes = await registry.tldNode.query({ origin });
        if (nodeRes.success && isNode(nodeRes.value) && !sameNode(nodeRes.value, tld.node)) {
            return err(
                new DotNsError(
                    "InvalidTld",
                    `protocolRegistry disagrees with itself: tld() ${suffix} derives ` +
                        `${tld.node} but tldNode() reports ${String(nodeRes.value)}`,
                ),
            );
        }

        log.debug("resolveTld", { protocolRegistry: address, suffix: tld.suffix, node: tld.node });
        return ok(tld);
    } catch (cause) {
        return err(new DotNsError("RegistryCall", "dotNS TLD read failed", { cause }));
    }
}

/**
 * Why a normalized name was refused.
 *
 * Two distinct answers, because they call for different things from the caller.
 * `TldMismatch` means the name is well formed but belongs to another
 * deployment — `alice.dot` handed to a `.paseo` network — which a product may
 * want to offer to correct, and which the SDK must never correct silently:
 * the two are separate registrations that may have different owners.
 * `InvalidName` means the labels themselves are malformed, and no rewrite helps.
 */
function nameError(input: string, normalized: string, tld: DotNsTld): DotNsError {
    if (!normalized.endsWith(tld.suffix)) {
        return new DotNsError(
            "TldMismatch",
            `dotNS name "${input}" is not on this deployment, which uses "${tld.suffix}"`,
        );
    }
    return new DotNsError("InvalidName", `Invalid dotNS name: "${input}"`);
}

/** Whether a value is a readable 32-byte node, and so usable as a cross-check. */
function isNode(value: unknown): value is HexString {
    return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** Case-insensitive 32-byte node compare, for the same reason as {@link sameAddress}. */
function sameNode(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * Resolve a dotNS name. `expiresAt` is omitted (no on-chain expiry here).
 *
 * Three outcomes, because the registry's resolver pointer is configuration, not
 * proof of existence:
 *
 *   - `ok(null)` — unregistered (`registry.owner` is zero).
 *   - `ok({ name, owner })` — registered, no forward record yet.
 *   - `ok({ name, owner, address })` — resolves.
 */
export async function resolveDotNs(
    name: string,
    opts: DotNsClientOptions,
): Promise<Result<DotNsRecord | null, DotNsError>> {
    // The TLD comes first because normalization and validation both need the
    // suffix. One read per runtime, cached; an invalid name therefore costs a
    // chain read on the first call and none after. Do not move validation back
    // in front of this — it cannot know what a valid name looks like yet.
    const tldRes = await resolveTld(opts);
    if (!tldRes.ok) return tldRes;
    const tld = tldRes.value;
    const normalized = normalizeDotNsName(name, tld.suffix);
    if (!isResolvableDotNsName(normalized, tld.suffix)) {
        return err(nameError(name, normalized, tld));
    }
    const node = namehash(normalized, tld);
    const addrs = await resolveDotNsAddresses(opts);
    if (!addrs.ok) return addrs;
    const registryAddr = addrs.value.registry;
    const origin = readOrigin(opts);
    log.debug("resolveDotNs", { name: normalized, node, registry: registryAddr });

    try {
        const registry = contractOf(opts.runtime, registryAddr as HexString, DOTNS_REGISTRY_ABI);

        const [ownerRes, resolverRes] = await Promise.all([
            registry.owner.query(node, { origin }),
            registry.resolver.query(node, { origin }),
        ]);
        if (!ownerRes.success) {
            return err(
                new DotNsError("RegistryCall", "registry.owner call failed", {
                    cause: ownerRes.value,
                }),
            );
        }
        if (!resolverRes.success) {
            return err(
                new DotNsError("RegistryCall", "registry.resolver call failed", {
                    cause: resolverRes.value,
                }),
            );
        }

        // Existence check: the getter falls back to the registrar's ERC-721
        // holder, and returns zero for a node with no record.
        const owner = ownerRes.value as HexString;
        if (isZero(owner)) return ok(null);

        // Only the forward resolver answers `addressOf`, so that is the one
        // pointer worth calling — an allowlist, not a denylist of the resolvers
        // we happen to have met. A node can legitimately point at the reverse
        // resolver (where registration parks it), the content resolver (a
        // product name serving content, and the ordinary case in practice), the
        // PoP resolver, or one deployed after this was written. None of them has
        // an address record to give, and all of them revert if asked — which
        // would surface as an infrastructure failure for a name that is simply
        // registered without a forward record.
        //
        // `setDotNsRecord` already compares against the forward resolver this
        // way; before this, the read and write paths disagreed about what a
        // pointer meant.
        const resolverAddr = resolverRes.value as HexString;
        const forwardAddr = addrs.value.resolver;
        if (!sameAddress(resolverAddr, forwardAddr)) {
            return ok({ name: normalized, owner });
        }

        const resolver = contractOf(opts.runtime, resolverAddr as HexString, DOTNS_RESOLVER_ABI);
        const addrRes = await resolver.addressOf.query(node, { origin });
        if (!addrRes.success) {
            return err(
                new DotNsError("RegistryCall", "resolver.addressOf call failed", {
                    cause: addrRes.value,
                }),
            );
        }
        const address = addrRes.value as HexString;
        // A forward resolver holding an empty record is still no forward record.
        if (isZero(address)) return ok({ name: normalized, owner });

        return ok({ address, name: normalized, owner });
    } catch (cause) {
        return err(
            new DotNsError("RegistryCall", `dotNS resolve failed for "${normalized}"`, { cause }),
        );
    }
}

/**
 * Reverse-resolve an account to its primary dotNS name.
 *
 * Single call: `reverseResolver.nameOf(account)`. `ok(null)` when no primary
 * name is set (empty string on-chain).
 */
export async function reverseDotNs(
    address: string,
    opts: DotNsClientOptions,
): Promise<Result<string | null, DotNsError>> {
    const addrs = await resolveDotNsAddresses(opts);
    if (!addrs.ok) return addrs;
    const reverseAddr = addrs.value.reverseResolver;
    log.debug("reverseDotNs", { address, reverseResolver: reverseAddr });
    try {
        const reverse = contractOf(
            opts.runtime,
            reverseAddr as HexString,
            DOTNS_REVERSE_RESOLVER_ABI,
        );
        const res = await reverse.nameOf.query(address, { origin: readOrigin(opts) });
        if (!res.success) {
            return err(
                new DotNsError("RegistryCall", "reverseResolver.nameOf call failed", {
                    cause: res.value,
                }),
            );
        }
        const name = res.value as string;
        return ok(name && name.length > 0 ? name : null);
    } catch (cause) {
        return err(
            new DotNsError("RegistryCall", `dotNS reverse failed for "${address}"`, { cause }),
        );
    }
}

/**
 * Whether PopRules still lets someone register `label` publicly. A name with no
 * live reservation is open. Under a live reservation, the rule depends on the
 * dotNS release: up to 1.0.0 the reservation's holder may still register it, and
 * from 1.1.0 nobody may, so it is taken only through a gateway claim. PopRules'
 * quote for the holder applies the connected release's rule. On a valid label the
 * quote reverts only when the name's band is closed to sale (`_requireShortNamesOpen`:
 * a base under 9 characters while `shortNamesEnabled` is off), so a revert means
 * nobody can register it either. Any other failure (a trap, an unmapped origin)
 * says nothing about the name and is an error.
 */
async function reservationLeavesNameOpen(
    popRules: ReturnType<typeof contractOf>,
    label: string,
    origin: SS58String,
): Promise<Result<boolean, DotNsError>> {
    const reservation = await popRules.isBaseNameReserved.query(label, { origin });
    if (!reservation.success) {
        return err(
            new DotNsError("RegistryCall", "PopRules.isBaseNameReserved call failed", {
                cause: reservation.value,
            }),
        );
    }
    const { isReserved, reservationOwner } = reservation.value as {
        isReserved: boolean;
        reservationOwner: string;
    };
    if (!isReserved) return ok(true);
    const quote = await popRules.priceWithoutCheck.query(label, reservationOwner, { origin });
    if (!quote.success) {
        if (isRevert(quote.value)) return ok(false);
        return err(
            new DotNsError("RegistryCall", "PopRules.priceWithoutCheck failed", {
                cause: quote.value,
            }),
        );
    }
    const { status } = quote.value as { status: number };
    return ok(status !== POP_STATUS.Reserved);
}

/**
 * Whether governance grants leave `node` open to public registration. From
 * dotNS 2.0.1, `register` refuses a name under a live grant on the name
 * whitelist, for every account. The whitelist of an earlier release has no
 * `granteeOfNode` and answers with an empty revert, which means no grant
 * applies. A deployment without a whitelist has no grants.
 */
async function grantLeavesNameOpen(
    opts: DotNsClientOptions,
    addresses: DotNsAddresses,
    node: HexString,
): Promise<Result<boolean, DotNsError>> {
    const origin = readOrigin(opts);
    const registry = contractOf(
        opts.runtime,
        addresses.protocolRegistry,
        DOTNS_PROTOCOL_REGISTRY_ABI,
    );
    const whitelist = await registry.get.query(DOTNS_NAME_WHITELIST_KEY, { origin });
    if (!whitelist.success) {
        return err(
            new DotNsError("RegistryCall", "protocolRegistry.get(nameWhitelist) call failed", {
                cause: whitelist.value,
            }),
        );
    }
    if (isZero(whitelist.value)) return ok(true);

    const grantee = await contractOf(
        opts.runtime,
        whitelist.value as HexString,
        DOTNS_NAME_WHITELIST_ABI,
    ).granteeOfNode.query(node, { origin });
    if (!grantee.success) {
        if (isEmptyRevert(grantee.value)) return ok(true);
        return err(
            new DotNsError("RegistryCall", "nameWhitelist.granteeOfNode call failed", {
                cause: grantee.value,
            }),
        );
    }
    return ok(isZero(grantee.value));
}

/**
 * Whether a dotNS name is available to claim.
 *
 * Separate reads, because "not minted" and "claimable" are different questions:
 *
 *   - `registrarController.available(label)`, the predicate `register` enforces
 *     through `_requireAvailableLabel`. Deliberately not inferred from
 *     resolution: a registered name has no forward record until its owner sets
 *     one, so that would report owned names as free.
 *   - `PopRules.classifyName(label)`, which is pure and owner-independent.
 *     Labels of 5 base characters or fewer are reserved for governance and can
 *     never be claimed, though the registrar still reports them as unminted.
 *   - `PopRules.isBaseNameReserved(label)`, for a name a user has reserved through
 *     the gateway: see {@link reservationLeavesNameOpen}.
 *   - `DotnsNameWhitelist.granteeOfNode(node)`, for a name under a live
 *     governance grant: see {@link grantLeavesNameOpen}.
 *
 * `ok(true)` means the name can be registered by someone. It does not mean the
 * caller can register it: labels of 6 to 8 characters additionally require a
 * personhood tier, which depends on the owner and is checked by
 * {@link prepareDotNsRegistration}.
 *
 * Validated first because both reads revert on labels we already reject.
 */
export async function isDotNsAvailable(
    name: string,
    opts: DotNsClientOptions,
): Promise<Result<boolean, DotNsError>> {
    const tldRes = await resolveTld(opts);
    if (!tldRes.ok) return tldRes;
    const tld = tldRes.value;
    const normalized = normalizeDotNsName(name, tld.suffix);
    if (!isValidDotNsName(normalized, tld.suffix)) {
        return err(nameError(name, normalized, tld));
    }
    // The registrar takes the bare label, without the TLD suffix.
    const label = stripSuffix(normalized, tld.suffix);
    const addrs = await resolveDotNsAddresses(opts);
    if (!addrs.ok) return addrs;
    const controllerAddr = addrs.value.registrarController;
    log.debug("isDotNsAvailable", { name: normalized, label, controller: controllerAddr });

    try {
        const controller = contractOf(
            opts.runtime,
            controllerAddr as HexString,
            DOTNS_REGISTRAR_CONTROLLER_ABI,
        );
        const popRules = contractOf(opts.runtime, addrs.value.popRules, DOTNS_POP_RULES_ABI);
        const origin = readOrigin(opts);
        const [res, classified] = await Promise.all([
            controller.available.query(label, { origin }),
            popRules.classifyName.query(label, { origin }),
        ]);
        if (!res.success) {
            return err(
                new DotNsError("RegistryCall", "registrarController.available call failed", {
                    cause: res.value,
                }),
            );
        }
        if (res.value !== true) return ok(false);

        // classifyName reverts on a label shape the registrar rejects, so a
        // failure here is surfaced rather than folded into `false`.
        if (!classified.success) {
            return err(
                new DotNsError("RegistryCall", "PopRules.classifyName call failed", {
                    cause: classified.value,
                }),
            );
        }
        const { requirement } = classified.value as { requirement: number; message: string };
        if (requirement === POP_STATUS.Reserved) return ok(false);
        const reservation = await reservationLeavesNameOpen(popRules, label, origin);
        if (!reservation.ok || !reservation.value) return reservation;
        return await grantLeavesNameOpen(opts, addrs.value, namehash(normalized, tld));
    } catch (cause) {
        return err(
            new DotNsError("RegistryCall", `dotNS availability check failed for "${normalized}"`, {
                cause,
            }),
        );
    }
}

// ── Writes ───────────────────────────────────────────────────────────
//
// Writes return prepared calls (`BatchableCall`) the caller submits with their
// own signer via `@parity/product-sdk-tx` — the surface stays signer-free, like
// the reads. Registration is a two-transaction commit-reveal, so it can't be a
// single call; `prepareDotNsRegistration` returns both plus the timing window.

/**
 * Prepare the calls binding a name to an address. Submit them in order with the
 * owner's signer via `batchSubmitAndWatch`; both are owner-gated.
 *
 * Returns two calls when the node still points at the reverse resolver (the
 * post-registration default): `registry.setResolver` first, or the record
 * written by `setAddress` is real but unreadable. One call once it is pointed.
 */
export async function setDotNsRecord(
    args: SetRecordArgs,
    opts: DotNsClientOptions,
): Promise<Result<BatchableCall[], DotNsError>> {
    const tldRes = await resolveTld(opts);
    if (!tldRes.ok) return tldRes;
    const tld = tldRes.value;
    const normalized = normalizeDotNsName(args.name, tld.suffix);
    if (!isResolvableDotNsName(normalized, tld.suffix)) {
        return err(nameError(args.name, normalized, tld));
    }
    // Both calls are owner-gated, so a dry-run from the fallback account would
    // revert and the error would look like a contract problem.
    const writer = requireWriteOrigin(opts, "setDotNsRecord");
    if (!writer.ok) return writer;
    const { origin } = writer.value;
    const node = namehash(normalized, tld);
    const addrs = await resolveDotNsAddresses(opts);
    if (!addrs.ok) return addrs;
    const registryAddr = addrs.value.registry;
    const resolverAddr = addrs.value.resolver;
    try {
        const registry = contractOf(opts.runtime, registryAddr as HexString, DOTNS_REGISTRY_ABI);
        const currentRes = await registry.resolver.query(node, { origin });
        if (!currentRes.success) {
            return err(
                new DotNsError("RegistryCall", "registry.resolver call failed", {
                    cause: currentRes.value,
                }),
            );
        }

        const calls: BatchableCall[] = [];
        if (!sameAddress(currentRes.value, resolverAddr)) {
            const pointer = await registry.setResolver.prepare(node, resolverAddr, { origin });
            if (!pointer.ok) {
                return err(
                    new DotNsError("RegistryCall", "registry.setResolver prepare failed", {
                        cause: pointer.error,
                    }),
                );
            }
            calls.push(pointer.value as BatchableCall);
        }

        const resolver = contractOf(
            opts.runtime,
            resolverAddr as HexString,
            DOTNS_RESOLVER_WRITE_ABI,
        );
        const prepared = await resolver.setAddress.prepare(node, args.address, { origin });
        if (!prepared.ok) {
            return err(
                new DotNsError("RegistryCall", "resolver.setAddress prepare failed", {
                    cause: prepared.error,
                }),
            );
        }
        calls.push(prepared.value as BatchableCall);

        return ok(calls);
    } catch (cause) {
        return err(new DotNsError("RegistryCall", "dotNS setRecord failed", { cause }));
    }
}

/** The prepared pieces of a dotNS registration. */
export interface DotNsRegistration {
    /** The random secret bound into both commit and register. */
    secret: HexString;
    /** The commitment hash (also encoded inside `commitCall`). */
    commitment: HexString;
    /** Submit first, with the owner's signer. */
    commitCall: BatchableCall;
    /** Seconds to wait after `commit` before `register` is accepted. */
    minCommitmentAge: bigint;
    /** Seconds after which the commitment expires and `register` is rejected. */
    maxCommitmentAge: bigint;
    /**
     * Quote at prepare time, at {@link DotNsRegistration.pricingVersion}, in
     * wei: the unit the contracts price in, 18 decimals whatever the chain's
     * native token has. The register call re-reads it at that same version and
     * attaches the plancks that cover it.
     */
    price: bigint;
    /** The most `register` may charge, in wei, as bound into the commitment. */
    maxPrice: bigint;
    /**
     * The pricing version bound into the commitment. `commit` stamps the
     * version current when it lands, and `register` reverts if the two differ,
     * so a pricing change before `commitCall` lands means preparing again:
     * `prepareRegisterCall` then fails with `PricingVersionChanged`.
     */
    pricingVersion: bigint;
    /**
     * Build the register call, once `minCommitmentAge` has elapsed.
     *
     * Deferred rather than returned up front: `register` consumes the
     * commitment, so dry-running it before `commitCall` lands reverts with
     * `CommitmentNotFound` and no call could be built at all. Deferring also
     * prices and sizes it against the state it will actually execute in.
     */
    prepareRegisterCall: () => Promise<Result<BatchableCall, DotNsError>>;
}

/**
 * What `register` will charge for a commitment stamped with `pricingVersion`,
 * and whether it will accept the owner at all.
 */
async function quoteRegistration(
    popRules: ReturnType<typeof contractOf>,
    label: string,
    owner: string,
    pricingVersion: bigint,
    origin: SS58String,
): Promise<Result<bigint, DotNsError>> {
    // `price(label)` is not what register charges: it skips every eligibility
    // rule and ignores the owner. The owner-aware variant reports the same
    // classification register applies, without reverting on it. Register
    // charges this price, at the commitment's pricing version, whether the
    // owner or another account pays.
    const quote = await popRules.priceWithoutCheckAtVersion.query(label, owner, pricingVersion, {
        origin,
    });
    if (!quote.success) {
        return err(
            new DotNsError("RegistryCall", "PopRules.priceWithoutCheckAtVersion failed", {
                cause: quote.value,
            }),
        );
    }
    const { price, status, userStatus, message } = quote.value as {
        price: bigint;
        status: number;
        userStatus: number;
        message: string;
    };
    if (status === POP_STATUS.Reserved) {
        return err(new DotNsError("NameReserved", `"${label}" is reserved: ${message}`));
    }
    if (userStatus < status) {
        return err(
            new DotNsError(
                "OwnerStatusInsufficient",
                `"${label}" requires personhood tier ${status}, owner has ${userStatus}: ${message}`,
            ),
        );
    }
    return ok(BigInt(price));
}

/** Reads the pallet-revive constant. Structural because `ContractRuntime` does not declare it. */
type NativeToEthRatioApi = {
    constants: { Revive: { NativeToEthRatio: () => Promise<number | bigint> } };
};

const nativeToEthRatioCache: RuntimeCache<bigint> = new WeakMap();
const NATIVE_TO_ETH_RATIO_KEY = "nativeToEthRatio";

/**
 * How many wei one planck of the chain's native token is worth to a contract:
 * pallet-revive's `NativeToEthRatio`. The contracts quote in wei, and a call's
 * attached value is in plancks, which the pallet multiplies by this ratio.
 */
function nativeToEthRatio(runtime: ContractRuntime): Promise<Result<bigint, DotNsError>> {
    return cachedPerRuntime(nativeToEthRatioCache, runtime, NATIVE_TO_ETH_RATIO_KEY, async () => {
        const unreadable = (detail: string, cause?: unknown) =>
            err(new DotNsError("RegistryCall", `Revive.NativeToEthRatio ${detail}`, { cause }));
        try {
            const read = (runtime.api as unknown as Partial<NativeToEthRatioApi>).constants?.Revive
                ?.NativeToEthRatio;
            if (typeof read !== "function") return unreadable("is not readable on this runtime");
            const ratio = BigInt(await read());
            return ratio > 0n ? ok(ratio) : unreadable(`is ${ratio}`);
        } catch (cause) {
            return unreadable("read failed", cause);
        }
    });
}

/** The fewest plancks whose value to a contract covers `wei`. */
function plancksCovering(wei: bigint, ratio: bigint): bigint {
    return (wei + ratio - 1n) / ratio;
}

function priceExceedsMax(label: string, price: bigint, maxPrice: bigint): DotNsError {
    return new DotNsError(
        "PriceExceedsMax",
        `"${label}" costs ${price}, above the registration's maxPrice of ${maxPrice}`,
    );
}

/**
 * Prepare a dotNS registration: the commit call, the shared secret, the timing
 * window, and a thunk that builds the register call afterwards.
 *
 *   1. submit `commitCall`
 *   2. wait `minCommitmentAge`, and register before `maxCommitmentAge`
 *   3. `await prepareRegisterCall()`, then submit what it returns
 *
 * Eligibility is checked here, before the caller pays for the commit: a
 * governance-reserved label, a name under a live governance grant, an owner
 * below the tier the label requires, or a `maxPrice` below the price, fails
 * now rather than on the second transaction.
 */
export async function prepareDotNsRegistration(
    args: RegisterDotNsArgs,
    opts: DotNsClientOptions,
): Promise<Result<DotNsRegistration, DotNsError>> {
    const tldRes = await resolveTld(opts);
    if (!tldRes.ok) return tldRes;
    const tld = tldRes.value;
    const normalized = normalizeDotNsName(args.name, tld.suffix);
    if (!isValidDotNsName(normalized, tld.suffix)) {
        return err(nameError(args.name, normalized, tld));
    }
    const writer = requireWriteOrigin(opts, "prepareDotNsRegistration");
    if (!writer.ok) return writer;
    const { origin } = writer.value;
    // The registrar takes the bare label, without the TLD suffix.
    const label = stripSuffix(normalized, tld.suffix);
    const addrs = await resolveDotNsAddresses(opts);
    if (!addrs.ok) return addrs;
    const controllerAddr = addrs.value.registrarController;
    const popRulesAddr = addrs.value.popRules;
    const secret = `0x${bytesToHex(randomBytes(32))}` as HexString;
    try {
        const controller = contractOf(
            opts.runtime,
            controllerAddr as HexString,
            DOTNS_REGISTRAR_CONTROLLER_ABI,
        );
        const popRules = contractOf(opts.runtime, popRulesAddr as HexString, DOTNS_POP_RULES_ABI);

        // Read first: the quote must be for the version the commitment binds.
        const versionRes = await popRules.pricingVersion.query({ origin });
        if (!versionRes.success) {
            return err(
                new DotNsError("RegistryCall", "PopRules.pricingVersion call failed", {
                    cause: versionRes.value,
                }),
            );
        }
        const pricingVersion = BigInt(versionRes.value as string | number | bigint);
        // Read before the commit: without it the register call cannot be built.
        const ratio = await nativeToEthRatio(opts.runtime);
        if (!ratio.ok) return ratio;

        const [availableRes, quote, grant, minRes, maxRes] = await Promise.all([
            controller.available.query(label, { origin }),
            quoteRegistration(popRules, label, args.owner, pricingVersion, origin),
            grantLeavesNameOpen(opts, addrs.value, namehash(normalized, tld)),
            controller.minCommitmentAge.query({ origin }),
            controller.maxCommitmentAge.query({ origin }),
        ]);
        // `register` runs _requireAvailableLabel before anything else, so a
        // taken name costs the caller a commit fee and then reverts.
        if (!availableRes.success) {
            return err(
                new DotNsError("RegistryCall", "registrarController.available call failed", {
                    cause: availableRes.value,
                }),
            );
        }
        if (availableRes.value !== true) {
            return err(new DotNsError("NameUnavailable", `"${label}" is already registered`));
        }
        if (!grant.ok) return grant;
        if (!grant.value) {
            return err(
                new DotNsError("NameReserved", `"${label}" is under a live governance grant`),
            );
        }
        if (!quote.ok) return quote;
        const maxPrice = args.maxPrice ?? quote.value;
        if (quote.value > maxPrice) return err(priceExceedsMax(label, quote.value, maxPrice));
        if (!minRes.success || !maxRes.success) {
            return err(
                new DotNsError("RegistryCall", "commitment window read failed", {
                    cause: minRes.success ? maxRes.value : minRes.value,
                }),
            );
        }
        const registration = {
            label,
            owner: args.owner,
            secret,
            reserved: args.reserved ?? false,
            maxPrice,
            pricingVersion,
        };
        const commitmentRes = await controller.makeCommitment.query(registration, { origin });
        if (!commitmentRes.success) {
            return err(
                new DotNsError("RegistryCall", "makeCommitment failed", {
                    cause: commitmentRes.value,
                }),
            );
        }
        const commitment = commitmentRes.value as HexString;

        const commitPrep = await controller.commit.prepare(commitment, { origin });
        if (!commitPrep.ok) {
            return err(
                new DotNsError("RegistryCall", "controller.commit prepare failed", {
                    cause: commitPrep.error,
                }),
            );
        }

        return ok({
            secret,
            commitment,
            commitCall: commitPrep.value as BatchableCall,
            minCommitmentAge: BigInt(minRes.value as string | number),
            maxCommitmentAge: BigInt(maxRes.value as string | number),
            price: quote.value,
            maxPrice,
            pricingVersion,
            prepareRegisterCall: async () => {
                const [landedAt, stamped] = await Promise.all([
                    controller.commitments.query(commitment, { origin }),
                    controller.committedPricingVersion.query(commitment, { origin }),
                ]);
                if (!landedAt.success || !stamped.success) {
                    return err(
                        new DotNsError("RegistryCall", "commitment read failed", {
                            cause: landedAt.success ? stamped.value : landedAt.value,
                        }),
                    );
                }
                // A commitment that has not landed is left to register's own
                // dry-run below, which names it. One that landed under another
                // pricing version can never be registered.
                const stampedVersion = BigInt(stamped.value as string | number | bigint);
                const landed = BigInt(landedAt.value as string | number | bigint) !== 0n;
                if (landed && stampedVersion !== pricingVersion) {
                    return err(
                        new DotNsError(
                            "PricingVersionChanged",
                            `"${label}" was committed under pricing version ${stampedVersion}, and the registration carries ${pricingVersion}: prepare it again`,
                        ),
                    );
                }
                // Re-quoted at the commitment's pricing version, which is what
                // register charges. At a fixed pricing version the price depends
                // on the label alone, so this matches the prepare-time quote. The
                // re-quote still refuses an owner whose tier dropped or a name
                // reserved since.
                const current = await quoteRegistration(
                    popRules,
                    label,
                    args.owner,
                    pricingVersion,
                    origin,
                );
                if (!current.ok) return current;
                if (current.value > maxPrice) {
                    return err(priceExceedsMax(label, current.value, maxPrice));
                }
                // The quote is in wei and the attached value in plancks.
                const prep = await controller.register.prepare(registration, {
                    value: plancksCovering(current.value, ratio.value),
                    origin,
                });
                if (!prep.ok) {
                    return err(
                        new DotNsError("RegistryCall", "controller.register prepare failed", {
                            cause: prep.error,
                        }),
                    );
                }
                return ok(prep.value as BatchableCall);
            },
        });
    } catch (cause) {
        return err(new DotNsError("RegistryCall", "dotNS registration prepare failed", { cause }));
    }
}
