// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { deriveH160, ss58Encode } from "@parity/product-sdk-address";
import {
    getAccountsProvider,
    type HostSignerOptions,
    type ProductAccountLookup,
    type RegisteredRingVrfKey,
    type RingLocation,
    type RingVrfKeyDisclosure,
    type RingVrfKeyHandle,
    type RingVrfPublicKey,
    type ProductProofContext,
    type RemotePermission,
    requestPermission,
    type VrfSignature,
    type VrfTranscriptItem,
} from "@parity/product-sdk-host";
import { createLogger } from "@parity/product-sdk-logger";

import { HostRejectedError, HostUnavailableError, type SignerError } from "../errors.js";
import { withRetry } from "../retry.js";
import type { ConnectionStatus, ProviderType, Result, SignerAccount } from "../types.js";
import { err, ok } from "../types.js";
import type { SignerProvider, Unsubscribe } from "./types.js";

const log = createLogger("signer:host");

/** Options for the Host API provider. */
export interface HostProviderOptions {
    /** SS58 prefix for address encoding. Default: 42 */
    ss58Prefix?: number;
    /** Max retry attempts for initial connection. Default: 3 */
    maxRetries?: number;
    /** Initial retry delay in ms. Default: 500 */
    retryDelay?: number;
    /**
     * Dapp identifier the SDK falls back to when {@link productAccount} is
     * not set, so `connect()` can still surface a usable account on hosts
     * that don't enumerate legacy accounts.
     *
     * Bare labels receive the legacy `.dot` suffix; already-qualified dotNS
     * names and local hosts stay unchanged before `getProductAccount(name, 0)`.
     * If the host rejects the derivation (e.g. the identifier isn't registered),
     * `connect()` resolves with an empty accounts list rather than
     * throwing — consumers can still drive the explicit signing paths
     * (`signMessageWithDotNsIdentity`, `getLegacyAccountSigner`).
     *
     * Wired through from `SignerManager` automatically; only set directly
     * when instantiating `HostProvider` outside the manager.
     */
    dappName?: string;
    /**
     * Custom accounts-provider loader. Defaults to `@parity/product-sdk-host`'s
     * `getAccountsProvider`, which returns `null` outside a host container.
     * Override for testing or custom host setups.
     * @internal
     */
    loadAccountsProvider?: () => Promise<AccountsProvider | null>;
    /**
     * Custom `ChainSubmit` permission requester. Defaults to a thin adapter over
     * `@parity/product-sdk-host`'s `requestPermission` that unwraps its `Result`
     * (throwing the typed error on the `err` channel). Override for testing.
     * @internal
     */
    requestChainSubmitPermissionFn?: (permission: RemotePermission) => Promise<boolean>;
    /**
     * Whether to request the host's `ChainSubmit` permission after a
     * successful `connect()`. Without this, subsequent signing requests are
     * rejected by the host with `PermissionDenied`. Default: `true`.
     *
     * Set to `false` if your app needs to defer the permission prompt or
     * drives it manually.
     *
     * (Previously named `requestTransactionSubmitPermission` — alias kept
     * for backwards compatibility but the new wire format uses `ChainSubmit`.)
     */
    requestChainSubmitPermission?: boolean;
    /** @deprecated Renamed to `requestChainSubmitPermission`. */
    requestTransactionSubmitPermission?: boolean;
    /**
     * If set, `connect()` returns a single product account for the given
     * `dotNsIdentifier`, skipping the legacy fetch entirely. For apps
     * that sign exclusively with a per-dapp derived account.
     *
     * Signing goes through the host's `createTransaction` path (see PR #96).
     */
    productAccount?: {
        /** App identifier (e.g., `"playground.dot"`). */
        dotNsIdentifier: string;
        /** Derivation index within the app scope. Default: 0. */
        derivationIndex?: number;
        /**
         * Populate `SignerAccount.name` best-effort from
         * `accounts.getUserId().primaryUsername`.
         *
         * On by default. Set to `false` to skip the fetch: `getUserId`
         * triggers a host identity-permission prompt, so apps that don't
         * render the user's name (those with their own display chain, e.g.
         * registry username → fallback) can opt out and avoid the prompt.
         * When enabled and the fetch fails (NotConnected, PermissionDenied,
         * codec drift) the name stays null and connect still succeeds. The
         * name can also be fetched later on demand via
         * {@link HostProvider.getUserId}. Default: `true`.
         */
        requestName?: boolean;
    };
}

function productIdentifierFromDappName(dappName: string): string {
    const isLocalHost = /^(?:localhost|127\.0\.0\.1|[^:]+\.localhost)(?::\d+)?$/i.test(dappName);
    const alreadyQualified = dappName.includes(".");
    return alreadyQualified || isLocalHost ? dappName : `${dappName}.dot`;
}

/**
 * A product account — an app-scoped derived account managed by the host wallet.
 *
 * The host derives a unique keypair for each app (identified by `dotNsIdentifier`)
 * so apps get their own account that the user controls but is scoped to the app.
 */
export interface ProductAccount {
    /** App identifier (e.g., "mark3t.dot"). */
    dotNsIdentifier: string;
    /** Derivation index within the app scope. Default: 0 */
    derivationIndex: number;
    /** Raw public key (32 bytes). */
    publicKey: Uint8Array;
}

/**
 * A contextual alias obtained from Ring VRF.
 *
 * Proves account membership in a ring without revealing which account.
 */
export interface ContextualAlias {
    /** Ring context (32 bytes). */
    context: Uint8Array;
    /** The Ring VRF alias bytes. */
    alias: Uint8Array;
}

/**
 * Ring VRF key-management and request shapes re-exported from
 * `@parity/product-sdk-host`. Host is a hard dependency, so these come from one
 * place rather than structural copies that could drift.
 */
export type {
    DerivationIndex,
    ProductAccountLookup,
    ProductProofContext,
    RegisteredRingVrfKey,
    RingVrfKeyDisclosure,
    RingLocation,
    RingVrfKeyHandle,
    RingVrfPublicKey,
    VrfSignature,
    VrfTranscriptItem,
} from "@parity/product-sdk-host";

/**
 * A Ring VRF proof plus the values needed to verify it downstream.
 *
 * Matches the product-sdk's decoded proof shape.
 */
export interface RingVRFProof {
    /** Raw ring VRF proof bytes. */
    proof: Uint8Array;
    /** Alias derived for the request's context. */
    contextualAlias: ContextualAlias;
    /** Index of the selected member key within the ring. */
    ringIndex: number;
    /** Ring revision the proof was generated against. */
    ringRevision: number;
}

// Minimal types matching product-sdk's actual API shape.
// We define these locally so the SDK remains an optional peer dep.
interface RawAccount {
    publicKey: Uint8Array;
    name?: string | undefined;
}

// Minimal neverthrow ResultAsync shape (product-sdk uses neverthrow internally)
interface NeverthrowResultAsync<T, E> {
    match: <A, B = A>(ok: (t: T) => A, err: (e: E) => B) => Promise<A | B>;
}

/** @internal */
export interface AccountsProvider {
    getLegacyAccounts: () => NeverthrowResultAsync<RawAccount[], unknown>;
    getLegacyAccountSigner: (account: {
        publicKey: Uint8Array;
    }) => import("@polkadot-api/signers-common").CommonSignerTxCreator;
    getProductAccount: (
        dotNsIdentifier: string,
        derivationIndex?: number,
    ) => NeverthrowResultAsync<RawAccount, unknown>;
    getProductAccountSigner: (
        account: ProductAccount,
        options?: HostSignerOptions,
    ) => import("@polkadot-api/signers-common").CommonSignerTxCreator;
    registerRingVrfKey: (
        index: number,
        ring: RingLocation,
    ) => NeverthrowResultAsync<RingVrfPublicKey, unknown>;
    listRingVrfKeys: (
        owner: string,
        disclosure?: RingVrfKeyDisclosure,
    ) => NeverthrowResultAsync<RegisteredRingVrfKey[], unknown>;
    getProductAccountAlias: (
        keyHandle: RingVrfKeyHandle,
        context: ProductProofContext,
        location: RingLocation,
    ) => NeverthrowResultAsync<ContextualAlias, unknown>;
    getUserId: () => NeverthrowResultAsync<{ primaryUsername: string }, unknown>;
    createRingVRFProof: (
        keyHandle: RingVrfKeyHandle,
        context: ProductProofContext,
        location: RingLocation,
        message: Uint8Array,
    ) => NeverthrowResultAsync<RingVRFProof, unknown>;
    signVrf: (
        account: ProductAccountLookup,
        transcriptLabel: Uint8Array,
        items: VrfTranscriptItem[],
    ) => NeverthrowResultAsync<VrfSignature, unknown>;
    subscribeAccountConnectionStatus: (
        callback: (status: string) => void,
    ) => { unsubscribe: () => void } | (() => void);
}

/* @integration */
async function defaultLoadAccountsProvider(): Promise<AccountsProvider | null> {
    // `@parity/product-sdk-host`'s provider is structurally compatible with the
    // (looser) shape declared above; the cast bridges the nominal gap.
    return (await getAccountsProvider()) as unknown as AccountsProvider | null;
}

/**
 * Default `requestChainSubmitPermissionFn`: bridge host's `Result`-returning
 * {@link requestPermission} back to the option's `Promise<boolean>` contract by
 * throwing the typed `HostError` on the `err` channel. The throw is caught
 * (and warned, not fatal) at the connect-time call site.
 */
async function defaultRequestChainSubmitPermission(permission: RemotePermission): Promise<boolean> {
    const result = await requestPermission(permission);
    if (!result.ok) throw result.error;
    return result.value;
}

/**
 * Provider for the Host API (Polkadot Desktop / Android).
 *
 * Backed by `@parity/product-sdk-host`'s `getAccountsProvider`, which talks to
 * the host over `@parity/truapi`. Apps running outside a host container — e.g.
 * a plain browser tab during `npm run dev` — get a `HOST_UNAVAILABLE` error
 * (the provider resolves to `null`) with actionable guidance, surfaced before
 * any host RPC call.
 *
 * Supports both non-product accounts (user's external wallets) and product
 * accounts (app-scoped derived accounts managed by the host).
 */
export class HostProvider implements SignerProvider {
    readonly type: ProviderType = "host";
    private readonly ss58Prefix: number;
    private readonly maxRetries: number;
    private readonly retryDelay: number;
    private readonly loadAccountsProvider: () => Promise<AccountsProvider | null>;
    private readonly requestChainSubmitPermissionFn: (
        permission: RemotePermission,
    ) => Promise<boolean>;
    private readonly requestChainSubmitPermission: boolean;
    private readonly productAccount: HostProviderOptions["productAccount"];
    private readonly dappName: string | undefined;

    private accountsProvider: AccountsProvider | null = null;
    private statusCleanup: (() => void) | null = null;
    private statusListeners = new Set<(status: ConnectionStatus) => void>();
    private accountListeners = new Set<(accounts: SignerAccount[]) => void>();
    /**
     * Whether the user is signed in to the host, as last seen. `connect()` sets it
     * from the account fetch: `true` when it got an account, `false` when the host
     * refused it as signed out, and otherwise `undefined` until the host's first
     * status sets it.
     */
    private signedIn: boolean | undefined = undefined;
    /** Aborts the account fetch a sign-in or a new session started. */
    private signInFetch: AbortController | null = null;
    /** The accounts last reported, from `connect()` or a listener. */
    private accounts: SignerAccount[] = [];
    /** Whether the user behind `accounts` declined to share their name, so it isn't asked for again. */
    private nameDeclined = false;
    /** The name request the host hasn't answered yet, and the account it is for. */
    private nameRequest: { address: string; answer: Promise<NameAnswer> } | null = null;

    constructor(options?: HostProviderOptions) {
        this.ss58Prefix = options?.ss58Prefix ?? 42;
        this.maxRetries = options?.maxRetries ?? 3;
        this.retryDelay = options?.retryDelay ?? 500;
        this.loadAccountsProvider = options?.loadAccountsProvider ?? defaultLoadAccountsProvider;
        this.requestChainSubmitPermissionFn =
            options?.requestChainSubmitPermissionFn ?? defaultRequestChainSubmitPermission;
        // New name takes precedence; fall back to the deprecated alias.
        this.requestChainSubmitPermission =
            options?.requestChainSubmitPermission ??
            options?.requestTransactionSubmitPermission ??
            true;
        this.productAccount = options?.productAccount;
        this.dappName = options?.dappName;
    }

    async connect(signal?: AbortSignal): Promise<Result<SignerAccount[], SignerError>> {
        log.debug("attempting Host API connection");

        return withRetry(
            async (attempt) => {
                if (signal?.aborted) {
                    return err(new HostUnavailableError("Connection aborted"));
                }
                return this.tryConnect(attempt >= this.maxRetries - 1, signal);
            },
            {
                maxAttempts: this.maxRetries,
                initialDelay: this.retryDelay,
                signal,
            },
        );
    }

    disconnect(): void {
        if (this.statusCleanup) {
            this.statusCleanup();
            this.statusCleanup = null;
        }
        this.accountsProvider = null;
        this.signedIn = undefined;
        this.accounts = [];
        this.nameDeclined = false;
        this.nameRequest = null;
        this.signInFetch?.abort();
        this.signInFetch = null;
        this.statusListeners.clear();
        this.accountListeners.clear();
        log.debug("host provider disconnected");
    }

    /**
     * Fires when the user signs in to the host (`"connected"`) or out of it
     * (`"disconnected"`). The host stays reachable either way, so this is not a
     * lost connection: the accounts follow through {@link onAccountsChange}.
     */
    onStatusChange(callback: (status: ConnectionStatus) => void): Unsubscribe {
        this.statusListeners.add(callback);
        return () => {
            this.statusListeners.delete(callback);
        };
    }

    /**
     * Fires `[]` when the user signs out of the host, and the accounts fetched
     * again when they sign in.
     */
    onAccountsChange(callback: (accounts: SignerAccount[]) => void): Unsubscribe {
        this.accountListeners.add(callback);
        return () => {
            this.accountListeners.delete(callback);
        };
    }

    // ── Product Account API ──────────────────────────────────────────

    /**
     * Get an app-scoped product account from the host.
     *
     * Product accounts are derived by the host wallet for each app, identified
     * by `dotNsIdentifier` (e.g., "mark3t.dot"). The user controls these accounts
     * but they are scoped to the requesting app.
     *
     * Requires a prior successful `connect()` call.
     */
    async getProductAccount(
        dotNsIdentifier: string,
        derivationIndex = 0,
    ): Promise<Result<SignerAccount, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const raw = (await this.accountsProvider
                .getProductAccount(dotNsIdentifier, derivationIndex)
                .match(
                    (account) => account,
                    (error) => {
                        // Preserve the raw tagged error as `cause` so the catch
                        // can classify it (e.g. NotConnected → signed-out).
                        throw new Error(
                            `Host rejected product account request: ${formatError(error)}`,
                            { cause: error },
                        );
                    },
                )) as RawAccount;

            const address = ss58Encode(raw.publicKey, this.ss58Prefix);
            const productAccount: ProductAccount = {
                dotNsIdentifier,
                derivationIndex,
                publicKey: raw.publicKey,
            };

            return ok({
                address,
                h160Address: deriveH160(raw.publicKey),
                publicKey: raw.publicKey,
                name: raw.name ?? null,
                source: "host" as const,
                getSigner: () => {
                    if (!this.accountsProvider) {
                        throw new Error("Host provider is disconnected");
                    }
                    return this.accountsProvider.getProductAccountSigner(productAccount);
                },
            });
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : "Failed to get product account";
            // A signed-out (NotConnected) failure is an expected state, not a
            // fault: log it at debug with a readable message rather than dumping
            // a raw Error at error level (whose props are non-enumerable and
            // serialize to `{}`). Genuine faults still log at error.
            const raw = rawHostError(cause);
            const nonTransient = isNonTransientHostError(raw);
            if (nonTransient) {
                log.debug("product account unavailable (expected, non-transient)", {
                    error: message,
                });
            } else {
                log.error("failed to get product account", { error: message });
            }
            return err(new HostRejectedError(message, nonTransient, { cause: raw }));
        }
    }

    /**
     * Get a PAPI 3 transaction creator for a product account.
     *
     * Convenience method for when you already have the product account details.
     * Requires a prior successful `connect()` call.
     *
     * Signing routes through the host's `createTransaction` path, so unknown
     * signed extensions (e.g. `AsPgas` on Paseo Next) are forwarded to the host
     * as opaque bytes for metadata-driven decoding. The signer picks a pipeline
     * version that declares them, version 1 for `AsPgas` on Asset Hub runtime 3004000.
     */
    getProductAccountSigner(
        account: ProductAccount,
        options?: HostSignerOptions,
    ): import("@polkadot-api/signers-common").CommonSignerTxCreator {
        if (!this.accountsProvider) {
            throw new Error("Host provider is not connected");
        }
        return this.accountsProvider.getProductAccountSigner(account, options);
    }

    /**
     * Register a ring-VRF key owned by the calling product.
     *
     * Call {@link listRingVrfKeys} afterward to obtain the opaque handle used
     * by alias and proof requests.
     */
    async registerRingVrfKey(
        index: number,
        ring: RingLocation,
    ): Promise<Result<RingVrfPublicKey, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const publicKey = (await this.accountsProvider.registerRingVrfKey(index, ring).match(
                (result) => result,
                (error) => {
                    throw new Error(
                        `Host rejected ring VRF key registration: ${formatError(error)}`,
                        { cause: error },
                    );
                },
            )) as RingVrfPublicKey;
            return ok(publicKey);
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : "Failed to register ring VRF key";
            log.error("failed to register ring VRF key", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    /** List an owner's registered ring-VRF keys. */
    async listRingVrfKeys(
        owner: string,
        disclosure: RingVrfKeyDisclosure = "Anonymized",
    ): Promise<Result<RegisteredRingVrfKey[], SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const keys = (await this.accountsProvider.listRingVrfKeys(owner, disclosure).match(
                (result) => result,
                (error) => {
                    throw new Error(
                        `Host rejected ring VRF key list request: ${formatError(error)}`,
                        { cause: error },
                    );
                },
            )) as RegisteredRingVrfKey[];
            return ok(keys);
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : "Failed to list registered ring VRF keys";
            log.error("failed to list registered ring VRF keys", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    /**
     * Get a contextual alias for a product account via Ring VRF.
     *
     * Aliases prove account membership in a ring without revealing which
     * account produced the alias. Derived from the registered key named by
     * `keyHandle` (see the host package's `registerRingVrfKey`).
     *
     * Requires a prior successful `connect()` call.
     */
    async getProductAccountAlias(
        keyHandle: RingVrfKeyHandle,
        context: ProductProofContext,
        location: RingLocation,
    ): Promise<Result<ContextualAlias, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const alias = (await this.accountsProvider
                .getProductAccountAlias(keyHandle, context, location)
                .match(
                    (result) => result,
                    (error) => {
                        throw new Error(`Host rejected alias request: ${formatError(error)}`, {
                            cause: error,
                        });
                    },
                )) as ContextualAlias;

            return ok(alias);
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : "Failed to get product account alias";
            log.error("failed to get product account alias", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    /**
     * Fetch the connected user's primary username from the host.
     *
     * Use this to retrieve the name lazily — e.g. on a profile screen that
     * actually displays it — when `connect()` ran without
     * `productAccount.requestName` (the default) and so never fetched it.
     * Like the connect-time fetch this triggers a host identity-permission
     * prompt; unlike it, the result is returned as a structured `Result` so
     * callers can react to a `PermissionDenied` / `NotConnected` rejection
     * explicitly instead of silently falling back to a nameless account.
     *
     * Requires a prior successful `connect()` call.
     */
    async getUserId(): Promise<Result<{ primaryUsername: string }, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const result = (await this.accountsProvider.getUserId().match(
                (value) => value,
                (error) => {
                    throw new Error(`Host rejected user id request: ${formatError(error)}`, {
                        cause: error,
                    });
                },
            )) as { primaryUsername: string };

            return ok(result);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : "Failed to get user id";
            log.error("failed to get user id", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    /**
     * Create a Ring VRF proof for anonymous operations.
     *
     * Proves that the explicitly selected registered key belongs to the ring
     * at the given location without revealing which member produced the proof.
     * Returns the proof plus its verification values ({@link RingVRFProof}).
     *
     * Requires a prior successful `connect()` call.
     */
    async createRingVRFProof(
        keyHandle: RingVrfKeyHandle,
        context: ProductProofContext,
        location: RingLocation,
        message: Uint8Array,
    ): Promise<Result<RingVRFProof, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const proof = (await this.accountsProvider
                .createRingVRFProof(keyHandle, context, location, message)
                .match(
                    (result) => result,
                    (error) => {
                        throw new Error(
                            `Host rejected Ring VRF proof request: ${formatError(error)}`,
                            { cause: error },
                        );
                    },
                )) as RingVRFProof;

            return ok(proof);
        } catch (cause) {
            const message =
                cause instanceof Error ? cause.message : "Failed to create Ring VRF proof";
            log.error("failed to create Ring VRF proof", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    /**
     * Produce an sr25519 VRF signature from a product account (RFC-0023).
     *
     * The host replays `transcriptLabel` and `items` into a Merlin transcript
     * and signs it. Requires a prior successful `connect()`.
     *
     * See `AccountsProvider.signVrf` for what the caller owns: domain
     * separation, freshness, transcript size, and the `AutoSigning` trade-off.
     */
    async signVrf(
        account: ProductAccountLookup,
        transcriptLabel: Uint8Array,
        items: VrfTranscriptItem[],
    ): Promise<Result<VrfSignature, SignerError>> {
        if (!this.accountsProvider) {
            return err(new HostUnavailableError("Host provider is not connected"));
        }

        try {
            const signature = (await this.accountsProvider
                .signVrf(account, transcriptLabel, items)
                .match(
                    (result) => result,
                    (error) => {
                        throw new Error(
                            `Host rejected VRF signing request: ${formatError(error)}`,
                            { cause: error },
                        );
                    },
                )) as VrfSignature;

            return ok(signature);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : "Failed to sign VRF";
            log.error("failed to sign VRF", { error: message });
            const raw = rawHostError(cause);
            return err(
                new HostRejectedError(message, isNonTransientHostError(raw), { cause: raw }),
            );
        }
    }

    // ── Private ──────────────────────────────────────────────────────

    /**
     * Fetch the accounts `connect()` resolves with (step 3), and whether an empty
     * list is because the user is signed out, or the user declined to share
     * their name. Once `signal` aborts, the name isn't asked for.
     */
    private async fetchAccounts(
        provider: AccountsProvider,
        isFinalAttempt: boolean,
        requestName = true,
        signal?: AbortSignal,
    ): Promise<Result<FetchedAccounts, SignerError>> {
        let signerAccounts: SignerAccount[];
        let signedOut = false;
        let nameDeclined = false;
        if (this.productAccount) {
            const accountResult = await this.fetchProductSignerAccount(
                provider,
                this.productAccount.dotNsIdentifier,
                this.productAccount.derivationIndex ?? 0,
                requestName && (this.productAccount.requestName ?? true),
                signal,
            );
            if (!accountResult.ok) {
                if (degradeOnAccountFailure(accountResult.error, isFinalAttempt)) {
                    signedOut = isSignedOutError(accountResult.error);
                    log.warn(
                        "product account unavailable (signed out or unregistered); resolving with empty accounts",
                        { dotNsIdentifier: this.productAccount.dotNsIdentifier },
                    );
                    signerAccounts = [];
                } else {
                    return err(accountResult.error);
                }
            } else {
                signerAccounts = [accountResult.value.account];
                nameDeclined = accountResult.value.nameDeclined;
            }
        } else if (this.dappName) {
            // Local hosts and already-qualified dotNS names are complete identifiers.
            // Only a bare product label receives the legacy `.dot` suffix.
            const dotNsIdentifier = productIdentifierFromDappName(this.dappName);
            const accountResult = await this.fetchProductSignerAccount(
                provider,
                dotNsIdentifier,
                0,
                requestName,
                signal,
            );
            if (!accountResult.ok) {
                if (!degradeOnAccountFailure(accountResult.error, isFinalAttempt)) {
                    return err(accountResult.error);
                }
                signedOut = isSignedOutError(accountResult.error);
                log.warn(
                    "host could not derive a product account for dappName; resolving with empty accounts",
                    {
                        dotNsIdentifier,
                        error: accountResult.error.message,
                    },
                );
                signerAccounts = [];
            } else {
                signerAccounts = [accountResult.value.account];
                nameDeclined = accountResult.value.nameDeclined;
            }
        } else {
            // No `productAccount`, no `dappName` — caller asked the SDK to
            // pick accounts with no hints. We can't, so resolve with an
            // empty list. Consumers driving explicit-name signing still
            // work; consumers expecting enumeration get a clear `[]`.
            log.warn(
                "no productAccount or dappName configured; resolving connect() with empty accounts",
            );
            signerAccounts = [];
        }

        return ok({ accounts: signerAccounts, signedOut, nameDeclined });
    }

    private async tryConnect(
        isFinalAttempt: boolean,
        signal?: AbortSignal,
    ): Promise<Result<SignerAccount[], SignerError>> {
        // Step 1: Obtain the host accounts provider. `null` (or a thrown error)
        // means we're not inside a host container.
        let provider: AccountsProvider | null;
        try {
            provider = await this.loadAccountsProvider();
        } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            log.warn("host accounts provider unavailable", { error: detail });
            return err(
                new HostUnavailableError(
                    cause instanceof Error
                        ? `host accounts provider failed: ${detail}`
                        : "host accounts provider is unavailable",
                    { cause },
                ),
            );
        }

        // Step 2: Verify we're actually running inside a host container.
        //
        // `getAccountsProvider()` resolves to `null` when the app isn't loaded
        // inside a Polkadot host container (e.g. a plain browser tab during
        // `npm run dev`, with no iframe under Polkadot Desktop or WebView under
        // Polkadot Mobile). Returning `HostUnavailableError` here — before any
        // host RPC call — matches the TSDoc contract ("Apps running outside a
        // host container will gracefully get a HOST_UNAVAILABLE error") and
        // gives consumers actionable guidance, rather than letting a later RPC
        // surface a misleading rejection.
        if (!provider) {
            log.warn("not inside a host container — Host API unavailable");
            return err(
                new HostUnavailableError(
                    "Host API is not available: not running inside a Polkadot host container. " +
                        "Open this app inside Polkadot Desktop or the Polkadot Mobile WebView, " +
                        "or pick a non-host signer provider (e.g. dev accounts).",
                ),
            );
        }
        this.accountsProvider = provider;

        // Step 3: Fetch accounts.
        //
        // Both branches end in `fetchProductSignerAccount`. The difference
        // is only where the dotNS identifier comes from:
        //  - explicit `productAccount` option (caller-supplied), OR
        //  - implicit derivation from `dappName` (the SDK-managed default
        //    for hosts that don't enumerate accounts, e.g. Polkadot Desktop).
        //
        // On hosts that don't enumerate accounts (PoP / product-account
        // hosts), `getLegacyAccounts()` returns `[]` by design — the host
        // exposes only per-dapp product accounts and never the user's
        // identity account. The implicit derivation path matches that
        // contract: derive the per-dapp account using the consumer's
        // `dappName` as the identifier, surface it on `connect()`. When
        // the host rejects the derivation (typically because the dapp's
        // dotNS identifier isn't registered for this user), we resolve
        // with an empty accounts list rather than throwing so consumers
        // can still drive the explicit-name signing paths
        // (`signMessageWithDotNsIdentity`, `getLegacyAccountSigner`).
        const fetched = await this.fetchAccounts(provider, isFinalAttempt, true, signal);
        if (!fetched.ok) return err(fetched.error);
        const signerAccounts = fetched.value.accounts;

        // Step 4: Watch whether the user is signed in. The host reports a string
        // union (`"Connected"` / `"Disconnected"`); match case-insensitively.
        // Subscribed before step 5, whose prompt can stay open for as long as
        // the user leaves it, so a sign-out or a new session meanwhile counts.
        this.signedIn =
            signerAccounts.length > 0 ? true : fetched.value.signedOut ? false : undefined;
        this.accounts = signerAccounts;
        this.nameDeclined = fetched.value.nameDeclined;
        const sub = provider.subscribeAccountConnectionStatus((status) => {
            this.handleSignInStatus(provider, String(status).toLowerCase() === "connected");
        });
        this.statusCleanup = typeof sub === "function" ? sub : () => sub.unsubscribe();

        // Step 5: Request ChainSubmit permission up-front.
        //
        // The host gates signing on this permission — without it, the
        // production host rejects every sign request with `PermissionDenied`
        // at both `handleSignPayload` (legacy account path) and
        // `host_create_transaction` (product-account path), which typically
        // manifests as a silently-hanging tx. Doing it once during connect()
        // matches what production apps need and spares consumers the
        // boilerplate.
        //
        // We don't fail `connect()` if this step fails: the consumer can still
        // use the signer for read-only code paths, and the actual sign call
        // will surface a clear error if permission is missing.
        if (this.requestChainSubmitPermission) {
            try {
                const granted = await this.requestChainSubmitPermissionFn({
                    tag: "ChainSubmit",
                    value: undefined,
                });
                if (granted) {
                    log.debug("ChainSubmit permission granted");
                } else {
                    log.warn(
                        "host denied the ChainSubmit permission; signing will fail until it is granted",
                    );
                }
            } catch (cause) {
                log.warn("failed to request ChainSubmit permission", {
                    error: cause instanceof Error ? cause.message : String(cause),
                });
            }
        }

        log.info("host connected", { accounts: this.accounts.length });

        // A sign-out or a new session during step 5 changed the accounts.
        return ok(this.accounts);
    }

    /**
     * Act on the host's sign-in status. The host sends its current status to each
     * new subscription first, so a sign-in or sign-out counts only as a change
     * from what is known.
     *
     * A sign-out clears the accounts, and a sign-in fetches them again here, on
     * this provider. Neither is a lost connection: a caller that connected again
     * on a sign-out would connect while signed out, get no accounts, and be told
     * it is signed out again, for as long as the user stays signed out.
     *
     * The host also sends `Connected` again, with no sign-out between, when it
     * replaces the session with another user's or updates the session's info.
     * Both fetch the account again, without the name, and the listeners hear
     * of it only when its address changed or a missing name arrived. The first
     * `Connected` counts too: the session may have been replaced while
     * `connect()` waited on the name, before anything was subscribed.
     */
    private handleSignInStatus(provider: AccountsProvider, signedIn: boolean): void {
        const known = this.signedIn;
        this.signedIn = signedIn;
        log.debug("host sign-in status", { signedIn });
        if (known === undefined) return;
        if (known === signedIn) {
            if (signedIn) {
                log.debug("host session replaced or updated; fetching accounts");
                this.signInFetch?.abort();
                void this.fetchAccountsAfterSignIn(provider, true);
            }
            return;
        }

        this.signInFetch?.abort();
        this.signInFetch = null;
        for (const listener of this.statusListeners) {
            listener(signedIn ? "connected" : "disconnected");
        }
        if (signedIn) {
            log.info("signed in to the host; fetching accounts");
            void this.fetchAccountsAfterSignIn(provider, false);
        } else {
            log.info("signed out of the host; clearing accounts");
            this.accounts = [];
            this.nameDeclined = false;
            this.nameRequest = null;
            for (const listener of this.accountListeners) listener([]);
        }
    }

    /**
     * Fetch the accounts after a sign-in or a new session, with the same retries
     * as `connect()` (a session the host is still setting up refuses as signed
     * out at first), and pass them to the account listeners unless a sign-out or
     * `disconnect()` came first.
     *
     * For a `Connected` while signed in (`session`), including one that finds no
     * account yet, the fetch skips the name, which can prompt the user. If the
     * addresses changed, the listeners get the new accounts at once, and again
     * with the name once it arrives, so `onConnect` gets the new account without
     * its name. While the account has no name, each `Connected` asks for it
     * again, as the host may only have found it since, until the user declines.
     * One that arrives while the account's name request is still open waits for
     * that answer, as asking again would prompt the user twice, and asks only if
     * the request failed.
     *
     * A session with no account clears the previous user's, and so does one the
     * host still refuses as signed out after the retries: the account of a
     * session whose info changed is then dropped until the next `Connected`,
     * which is the safe side for a session that may be another user's. A fetch
     * that fails outright keeps the accounts.
     */
    private async fetchAccountsAfterSignIn(
        provider: AccountsProvider,
        session: boolean,
    ): Promise<void> {
        const controller = new AbortController();
        this.signInFetch = controller;
        const result = await withRetry(
            (attempt) =>
                this.fetchAccounts(
                    provider,
                    attempt >= this.maxRetries - 1,
                    !session,
                    controller.signal,
                ),
            {
                maxAttempts: this.maxRetries,
                initialDelay: this.retryDelay,
                signal: controller.signal,
            },
        );
        if (controller.signal.aborted) return;
        if (!result.ok) {
            this.signInFetch = null;
            log.warn("could not fetch accounts after signing in", {
                error: result.error.message,
            });
            return;
        }
        const accounts = result.value.accounts;
        const same = session && sameAddresses(accounts, this.accounts);
        if (session ? same && !this.missesName() : accounts.length === 0) {
            this.signInFetch = null;
            return;
        }
        if (!same) {
            this.nameDeclined = result.value.nameDeclined;
            if (session) {
                log.info("host session replaced; switching accounts", {
                    accounts: accounts.length,
                });
            }
            this.reportAccounts(accounts);
        }
        // The name can wait on a prompt, so the new user's account goes out first.
        if (session && this.missesName()) {
            const joined = this.nameRequest?.address === this.accounts[0]?.address;
            let named = await this.fetchAccounts(provider, true, true, controller.signal);
            if (controller.signal.aborted) return;
            // The request it joined was sent before this `Connected`, so the host
            // may have found the name since.
            if (
                joined &&
                named.ok &&
                !named.value.nameDeclined &&
                lacksName(named.value.accounts)
            ) {
                named = await this.fetchAccounts(provider, true, true, controller.signal);
                if (controller.signal.aborted) return;
            }
            if (named.ok && sameAddresses(named.value.accounts, this.accounts)) {
                this.nameDeclined = named.value.nameDeclined;
                if (named.value.accounts.some((a) => a.name != null)) {
                    this.reportAccounts(named.value.accounts);
                }
            }
        }
        this.signInFetch = null;
    }

    private reportAccounts(accounts: SignerAccount[]): void {
        this.accounts = accounts;
        for (const listener of this.accountListeners) listener(accounts);
    }

    /** Whether the reported account lacks a name worth asking the host for. */
    private missesName(): boolean {
        return this.requestsName() && !this.nameDeclined && lacksName(this.accounts);
    }

    /** Whether the account fetch asks the host for the user's name. */
    private requestsName(): boolean {
        return this.productAccount
            ? (this.productAccount.requestName ?? true)
            : this.dappName !== undefined;
    }

    private async fetchProductSignerAccount(
        provider: AccountsProvider,
        dotNsIdentifier: string,
        derivationIndex: number,
        requestName: boolean,
        signal?: AbortSignal,
    ): Promise<Result<{ account: SignerAccount; nameDeclined: boolean }, SignerError>> {
        const accountResult = await this.getProductAccount(dotNsIdentifier, derivationIndex);
        if (!accountResult.ok) return accountResult;
        const account = accountResult.value;
        // The name fetch is on by default; `requestName: false` opts out.
        // `getUserId` triggers a host identity-permission prompt, so apps
        // that don't render the user's name can skip it. It runs after the
        // account fetch, so a user with no account isn't prompted, and the
        // request is known to be for this account. A sign-out, a new session or
        // `disconnect()` meanwhile leaves no one to ask.
        const stale = signal?.aborted || this.accountsProvider !== provider;
        if (!requestName || stale) return ok({ account, nameDeclined: false });
        const { name, declined } = await this.fetchName(provider, account.address);
        return ok({ account: { ...account, name: account.name ?? name }, nameDeclined: declined });
    }

    /**
     * Ask the host for the name of the user behind `address`, or wait for the
     * answer to a request already open for them. Never for another user's: the
     * host answers with the user who was signed in when the request was sent.
     *
     * A failure (NotConnected, PermissionDenied, codec drift) resolves to a
     * `null` name so it never aborts connect.
     */
    private fetchName(provider: AccountsProvider, address: string): Promise<NameAnswer> {
        if (this.nameRequest?.address === address) return this.nameRequest.answer;
        const request = { address, answer: requestPrimaryUsername(provider) };
        this.nameRequest = request;
        void request.answer.then(() => {
            if (this.nameRequest === request) this.nameRequest = null;
        });
        return request.answer;
    }
}

/** The host's answer to a name request. */
interface NameAnswer {
    name: string | null;
    /** The user declined to share their name. */
    declined: boolean;
}

/** Ask the host for the user's name. Never rejects. */
async function requestPrimaryUsername(provider: AccountsProvider): Promise<NameAnswer> {
    try {
        return await provider.getUserId().match<NameAnswer>(
            (result) => ({ name: result.primaryUsername, declined: false }),
            (error) => {
                log.debug("getUserId failed; product account name stays null", {
                    error: formatError(error),
                });
                return { name: null, declined: hasHostErrorTag(error, NAME_DECLINED_TAGS) };
            },
        );
    } catch (cause) {
        log.debug("getUserId threw; product account name stays null", {
            error: cause instanceof Error ? cause.message : String(cause),
        });
        return { name: null, declined: false };
    }
}

/** What one account fetch found. */
interface FetchedAccounts {
    accounts: SignerAccount[];
    /** The list is empty because the user is signed out. */
    signedOut: boolean;
    /** The user declined to share their name. */
    nameDeclined: boolean;
}

/** Whether an account in the list has no name. */
function lacksName(accounts: readonly SignerAccount[]): boolean {
    return accounts.some((account) => account.name == null);
}

/** Whether two account lists have the same addresses, in order. */
function sameAddresses(a: readonly SignerAccount[], b: readonly SignerAccount[]): boolean {
    return a.length === b.length && a.every((account, i) => account.address === b[i]?.address);
}

/**
 * Recover the host's own error from the wrapper thrown inside a `.match()` arm.
 *
 * Falls back to the wrapper when it carries no inner cause: a provider method
 * that throws synchronously (a host predating the call, so the method is
 * missing) never sets one, and dropping it would lose the only error there is.
 */
function rawHostError(cause: unknown): unknown {
    return cause instanceof Error ? (cause.cause ?? cause) : cause;
}

/**
 * Tags that represent an expected signed-out / not-yet-connected state rather
 * than a fault. When a product-account fetch fails with one of these, the SDK
 * degrades to read-only (empty accounts) instead of erroring and retrying —
 * it's the user not being signed in, which no amount of retrying will fix.
 */
const NON_TRANSIENT_HOST_TAGS: ReadonlySet<string> = new Set([
    // User is signed out.
    "NotConnected",
    // The product's dotNS identifier isn't registered/valid for this user —
    // the same condition the `dappName` branch already soft-degrades for.
    // Retrying can't fix either; both resolve to read-only.
    "DomainNotValid",
]);

/**
 * Non-transient tags that are nonetheless worth one more attempt.
 *
 * `NotConnected` carries two states the host does not distinguish: the user is
 * signed out, and the session exists but is being re-established (after a host
 * account switch, the core re-mints it, and a product account queried in that
 * window is refused). The first is permanent, the second clears on its own in
 * milliseconds, and both arrive as the same tag.
 *
 * So retry it, and only degrade to read-only once the attempts are spent.
 * Signed-out reaches the same empty-accounts state as before, just a retry
 * cycle later; a re-mint in flight now recovers instead of leaving the product
 * connected with no accounts and nothing to prompt another try.
 */
const RETRY_BEFORE_DEGRADING_TAGS: ReadonlySet<string> = new Set(["NotConnected"]);

/** Is a failed product-account fetch the host saying the user is signed out? */
function isSignedOutError(error: SignerError): boolean {
    return error instanceof HostRejectedError && hasHostErrorTag(error.cause, SIGNED_OUT_TAGS);
}

/** The host's tag for a user who is not signed in. */
const SIGNED_OUT_TAGS: ReadonlySet<string> = new Set(["NotConnected"]);

/** The host's tag for a user who declined to share their name. */
const NAME_DECLINED_TAGS: ReadonlySet<string> = new Set(["PermissionDenied"]);

/**
 * Should a failed product-account fetch degrade `connect()` to read-only
 * (`ok([])`), or be returned so the retry loop can have another go?
 *
 * Both `connect()` branches ask this, so `productAccount` and `dappName` stay
 * symmetric — they did not, and the `dappName` branch degraded on any failure
 * at all, including timeouts no retry had been given a chance to clear.
 */
function degradeOnAccountFailure(error: SignerError, isFinalAttempt: boolean): boolean {
    if (!(error instanceof HostRejectedError) || !error.nonTransient) return false;
    if (isFinalAttempt) return true;
    return !hasHostErrorTag(error.cause, RETRY_BEFORE_DEGRADING_TAGS);
}

/**
 * Does a host error represent a non-transient, expected condition (e.g. the
 * user is signed out)? Walks the tagged-enum chain the same way
 * {@link formatError} does — the identifying tag can sit at the outer level or
 * nested inside a `{ tag: "v1"|"Domain", value: … }` versioned envelope — so a
 * match anywhere in the chain counts.
 */
function isNonTransientHostError(error: unknown): boolean {
    return hasHostErrorTag(error, NON_TRANSIENT_HOST_TAGS);
}

/** Walk a host error's tagged-enum chain looking for any of `tags`. */
function hasHostErrorTag(error: unknown, tags: ReadonlySet<string>): boolean {
    let node: unknown = error;
    // Bounded walk: envelopes are shallow (Domain → V1 → domain error).
    for (let depth = 0; node && typeof node === "object" && depth < 8; depth++) {
        const tag = (node as { tag?: unknown }).tag;
        if (typeof tag === "string" && tags.has(tag)) return true;
        node = (node as { value?: unknown }).value;
    }
    return false;
}

/**
 * Format a host-error for logging.
 *
 * host-api errors come back as `{ tag: "v1", value: <inner> }` where the
 * inner can be either another tagged enum (with its own tag/value) or a
 * plain `Error`-shaped object surfacing client-side codec failures
 * (e.g. `GenericError: inner[tag] is not a function` when the SDK
 * encodes a request the codec doesn't understand).
 *
 * Walking the value side as well as the tag means schema drift between
 * host-api versions and the SDK produces something more diagnostic than
 * just the outermost wrapper tag.
 */
function formatError(error: unknown): string {
    if (!error || typeof error !== "object") return String(error);
    const e = error as Record<string, unknown>;
    // truapi GenericError is { reason } with no `tag`.
    if (!("tag" in e)) {
        if (typeof e.reason === "string") return e.reason;
        if (typeof e.message === "string") return e.message;
        return describeValue(error);
    }

    const outerTag = String(e.tag);
    const inner = e.value;

    // Inner is an Error-shaped object with name/message — surface those.
    if (inner && typeof inner === "object") {
        const innerObj = inner as Record<string, unknown>;
        if (typeof innerObj.message === "string") {
            const innerName =
                typeof innerObj.name === "string" && innerObj.name !== "Error"
                    ? `${innerObj.name}: `
                    : "";
            return `${outerTag} → ${innerName}${innerObj.message}`;
        }
        // Inner is a nested tagged-enum — recurse.
        if ("tag" in innerObj) {
            return `${outerTag} → ${formatError(inner)}`;
        }
        // Inner is a GenericError-shaped payload, e.g. `Unknown: { reason }`.
        if (typeof innerObj.reason === "string") {
            return `${outerTag} → ${innerObj.reason}`;
        }
    }

    // Inner is any other value: show it, serialized when it is an object, so a
    // payload does not collapse to "[object Object]".
    if (inner !== undefined) {
        return `${outerTag} (${describeValue(inner)})`;
    }
    return outerTag;
}

/** Longest serialized payload {@link describeValue} returns before eliding the rest. */
const MAX_DESCRIBED_CHARS = 500;
/** Bytes of a byte array {@link describeValue} shows before giving only its length. */
const MAX_DESCRIBED_BYTES = 64;

/**
 * A value as it reads in an error message: a primitive via `String`, an object as
 * JSON with bigints as decimal strings, byte arrays as hex (the first
 * {@link MAX_DESCRIBED_BYTES}, then the length) and a nested `Error` as its name,
 * message, own fields (an RPC error's `code` or `data`) and cause. An object met
 * a second time prints as "[repeated]", whether it is shared or a cycle, which
 * keeps the walk linear; output past {@link MAX_DESCRIBED_CHARS} is elided.
 */
function describeValue(value: unknown): string {
    if (value === null || typeof value !== "object") return String(value);
    const seen = new WeakSet<object>();
    let json: string | undefined;
    try {
        json = JSON.stringify(value, (_key, v: unknown) => {
            if (typeof v === "bigint") return v.toString();
            if (v instanceof Uint8Array) {
                const shown = Array.from(v.subarray(0, MAX_DESCRIBED_BYTES), (b) =>
                    b.toString(16).padStart(2, "0"),
                );
                return `0x${shown.join("")}${v.length > MAX_DESCRIBED_BYTES ? `…(${v.length} B)` : ""}`;
            }
            if (v === null || typeof v !== "object") return v;
            if (seen.has(v)) return "[repeated]";
            seen.add(v);
            return v instanceof Error ? errorFields(v) : v;
        });
    } catch {
        return String(value);
    }
    if (json === undefined) return String(value);
    return json.length > MAX_DESCRIBED_CHARS ? `${json.slice(0, MAX_DESCRIBED_CHARS)}…` : json;
}

/**
 * An `Error` as {@link describeValue} serializes it: name and message, its own
 * enumerable fields, then cause. `JSON.stringify` alone keeps only the own
 * enumerable fields, since `message` and `cause` are not enumerable and `name`
 * is usually inherited.
 */
function errorFields(error: Error): Record<string, unknown> {
    const fields: Record<string, unknown> = { name: error.name, message: error.message };
    Object.assign(fields, error);
    if (error.cause !== undefined) fields.cause = error.cause;
    return fields;
}

if (import.meta.vitest) {
    const { test, expect, describe, vi, beforeEach } = import.meta.vitest;
    describe("productIdentifierFromDappName", () => {
        test("bare label receives .dot", () => {
            expect(productIdentifierFromDappName("my-cli")).toBe("my-cli.dot");
        });

        test("bare label with hyphen receives .dot", () => {
            expect(productIdentifierFromDappName("host-playground")).toBe("host-playground.dot");
        });

        test(".dot suffix is preserved (already qualified)", () => {
            expect(productIdentifierFromDappName("my-cli.dot")).toBe("my-cli.dot");
        });

        test(".paseo suffix is preserved (already qualified)", () => {
            expect(productIdentifierFromDappName("host-playground.paseo")).toBe(
                "host-playground.paseo",
            );
        });

        test("localhost is preserved unchanged", () => {
            expect(productIdentifierFromDappName("localhost")).toBe("localhost");
        });

        test("localhost with port is preserved unchanged", () => {
            expect(productIdentifierFromDappName("localhost:3000")).toBe("localhost:3000");
        });

        test("127.0.0.1 is preserved unchanged", () => {
            expect(productIdentifierFromDappName("127.0.0.1")).toBe("127.0.0.1");
        });

        test("127.0.0.1 with port is preserved unchanged", () => {
            expect(productIdentifierFromDappName("127.0.0.1:8080")).toBe("127.0.0.1:8080");
        });

        test("app.localhost is preserved unchanged", () => {
            expect(productIdentifierFromDappName("app.localhost")).toBe("app.localhost");
        });

        test("app.localhost with port is preserved unchanged", () => {
            expect(productIdentifierFromDappName("app.localhost:3000")).toBe("app.localhost:3000");
        });
    });

    interface RawAccountTest {
        publicKey: Uint8Array;
        name?: string | undefined;
    }

    function createMockProvider(
        options: {
            accounts?: RawAccountTest[];
            shouldReject?: boolean;
            error?: unknown;
            primaryUsername?: string;
        } = {},
    ) {
        const accounts = options.accounts ?? [];
        const shouldReject = options.shouldReject ?? false;
        const mockSigner = {
            publicKey: new Uint8Array(32).fill(0xbb),
        } as unknown as import("@polkadot-api/signers-common").CommonSignerTxCreator;

        return {
            getLegacyAccounts: vi.fn().mockReturnValue({
                match: async (
                    onOk: (v: RawAccountTest[]) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk(accounts);
                },
            }),
            getLegacyAccountSigner: vi.fn().mockReturnValue(mockSigner),
            getProductAccount: vi.fn().mockReturnValue({
                match: async (
                    onOk: (v: RawAccountTest) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk(accounts[0] ?? { publicKey: new Uint8Array(32), name: undefined });
                },
            }),
            getProductAccountSigner: vi.fn().mockReturnValue(mockSigner),
            registerRingVrfKey: vi.fn().mockReturnValue({
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk(new Uint8Array([3, 4]));
                },
            }),
            listRingVrfKeys: vi.fn().mockReturnValue({
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk([]);
                },
            }),
            getProductAccountAlias: vi.fn().mockReturnValue({
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk({
                        context: new Uint8Array(32).fill(0x01),
                        alias: new Uint8Array(64).fill(0x02),
                    });
                },
            }),
            createRingVRFProof: vi.fn().mockReturnValue({
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk({
                        proof: new Uint8Array(128).fill(0x03),
                        contextualAlias: {
                            context: new Uint8Array(32).fill(0x01),
                            alias: new Uint8Array(64).fill(0x02),
                        },
                        ringIndex: 0,
                        ringRevision: 0,
                    });
                },
            }),
            signVrf: vi.fn().mockReturnValue({
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk({
                        preOutput: new Uint8Array(32).fill(0x04),
                        proof: new Uint8Array(64).fill(0x05),
                    });
                },
            }),
            subscribeAccountConnectionStatus: vi.fn().mockReturnValue(() => {}),
            getUserId: vi.fn().mockReturnValue({
                match: async (
                    onOk: (v: { primaryUsername: string }) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => {
                    if (shouldReject) {
                        return onErr(options.error ?? "Unknown");
                    }
                    return onOk({ primaryUsername: options.primaryUsername ?? "" });
                },
            }),
        };
    }

    /** Wrap a mock accounts provider as the loader the HostProvider expects. */
    function loadProvider(mockProvider: ReturnType<typeof createMockProvider>) {
        return () => Promise.resolve(mockProvider as unknown as AccountsProvider);
    }

    /** A permission requester spy that always grants, unless overridden. */
    function grantPermission() {
        return vi.fn<(permission: RemotePermission) => Promise<boolean>>().mockResolvedValue(true);
    }

    /** A connected HostProvider over `mockProvider`, with a product account. */
    async function connectedProvider(mockProvider: ReturnType<typeof createMockProvider>) {
        const provider = new HostProvider({
            maxRetries: 1,
            loadAccountsProvider: loadProvider(mockProvider),
            requestChainSubmitPermissionFn: grantPermission(),
            productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
        });
        await provider.connect();
        return provider;
    }

    /** A mock with the one account `connect()` needs, so the call under test fails first. */
    function withAccount() {
        return createMockProvider({
            accounts: [{ publicKey: new Uint8Array(32).fill(0xa2), name: undefined }],
        });
    }

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    describe("HostProvider", () => {
        test("returns HOST_UNAVAILABLE when the accounts-provider loader throws", async () => {
            const thrown = new Error("boom");
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: () => Promise.reject(thrown),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(HostUnavailableError);
                expect(result.error.message).toContain("boom");
                // The loader's error is the only account of why the host failed.
                expect(result.error.cause).toBe(thrown);
            }
        });

        test("returns HOST_UNAVAILABLE when not inside a host container (provider null)", async () => {
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: () => Promise.resolve(null),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(HostUnavailableError);
            }
        });

        test("returns HOST_UNAVAILABLE with actionable guidance when not inside a host container", async () => {
            // Outside a host container `getAccountsProvider()` resolves to null;
            // connect() returns a HostUnavailableError naming the host container
            // and pointing the user at the fix path — without making any host
            // RPC call. (Repro for playground-cli#4: `npm run dev` opens
            // localhost in a plain browser tab — no iframe, no WebView.)
            const mockProvider = createMockProvider({ accounts: [] });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: () => Promise.resolve(null),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(HostUnavailableError);
                expect(result.error.message).toMatch(
                    /not running inside a Polkadot host container/i,
                );
                expect(result.error.message).toMatch(/Polkadot Desktop|Polkadot Mobile/i);
            }
            // We never reached `getLegacyAccounts()` — proves the env check
            // short-circuits before any RPC call, so users in a dev browser
            // never see the upstream exception text leak through.
            expect(mockProvider.getLegacyAccounts).not.toHaveBeenCalled();
        });

        test("connect with dappName fallback derives a product account", async () => {
            // Without an explicit `productAccount`, the SDK derives the
            // dotNS identifier from `dappName` (with `.dot` appended if
            // missing). This is the path hosts that don't enumerate
            // accounts (PoP / Polkadot Desktop) take by default.
            const productPubkey = new Uint8Array(32).fill(0x42);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
                primaryUsername: "alice",
            });
            const provider = new HostProvider({
                maxRetries: 1,
                dappName: "my-cli",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toHaveLength(1);
                expect(result.value[0].publicKey).toEqual(productPubkey);
                expect(result.value[0].source).toBe("host");
            }
            // `.dot` appended automatically.
            expect(mockProvider.getProductAccount).toHaveBeenCalledWith("my-cli.dot", 0);
        });

        test("connect with productAccount soft-degrades to [] when signed out (NotConnected)", async () => {
            // The real signed-out error truapi 0.4 puts on the err channel is the
            // full CallErrorValue envelope: Domain → V1 → NotConnected. Verified
            // against truapi's own `client.test.ts` (getAccount error fixture:
            // `{ tag: "Domain", value: { tag: "V1", value: { tag: "NotConnected" } } }`).
            const mockProvider = createMockProvider({
                shouldReject: true,
                error: {
                    tag: "Domain",
                    value: { tag: "V1", value: { tag: "NotConnected", value: undefined } },
                },
            });
            const provider = new HostProvider({
                maxRetries: 3,
                productAccount: { dotNsIdentifier: "my-cli.dot" },
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            // Resolves read-only rather than erroring.
            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value).toEqual([]);
            // Retried first: `NotConnected` is also what an in-flight session
            // re-mint returns, and the host doesn't distinguish the two.
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(3);
        });

        test("connect with productAccount soft-degrades on a bare NotConnected tag too", async () => {
            // Defensive: some host builds / versions may surface the tag unwrapped.
            const mockProvider = createMockProvider({
                shouldReject: true,
                error: { tag: "NotConnected" },
            });
            const provider = new HostProvider({
                maxRetries: 3,
                productAccount: { dotNsIdentifier: "my-cli.dot" },
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value).toEqual([]);
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(3);
        });

        test("connect recovers when a re-minting session frees up mid-retry", async () => {
            // The switch-account case: the first query lands while the core is
            // re-minting the session, the next one succeeds. Before both
            // branches shared a classifier this degraded to [] and stayed there.
            const productPubkey = new Uint8Array(32).fill(0x42);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
            });
            let calls = 0;
            mockProvider.getProductAccount.mockReturnValue({
                match: async (
                    onOk: (v: RawAccountTest) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => {
                    calls += 1;
                    if (calls === 1) {
                        return onErr({
                            tag: "Domain",
                            value: { tag: "V1", value: { tag: "NotConnected", value: undefined } },
                        });
                    }
                    return onOk({ publicKey: productPubkey, name: undefined });
                },
            });
            const provider = new HostProvider({
                maxRetries: 3,
                retryDelay: 0,
                dappName: "my-cli",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value).toHaveLength(1);
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(2);
        });

        test("connect with productAccount surfaces + retries a transient failure", async () => {
            const mockProvider = createMockProvider({
                shouldReject: true,
                error: { tag: "SomethingTransient", value: { reason: "flaky" } },
            });
            const provider = new HostProvider({
                maxRetries: 3,
                retryDelay: 0,
                productAccount: { dotNsIdentifier: "my-cli.dot" },
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            // Transient failure is NOT swallowed — it errors...
            expect(result.ok).toBe(false);
            // ...and was retried the full maxRetries times.
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(3);
        });

        test("connect with dappName already ending in .dot doesn't double-append", async () => {
            const productPubkey = new Uint8Array(32).fill(0x77);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
            });
            const provider = new HostProvider({
                maxRetries: 1,
                dappName: "my-cli.dot",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            expect(mockProvider.getProductAccount).toHaveBeenCalledWith("my-cli.dot", 0);
        });

        test("connect preserves a local host dappName", async () => {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0x78), name: undefined }],
            });
            const provider = new HostProvider({
                maxRetries: 1,
                dappName: "localhost:3000",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });

            const result = await provider.connect();

            expect(result.ok).toBe(true);
            expect(mockProvider.getProductAccount).toHaveBeenCalledWith("localhost:3000", 0);
        });

        test("connect succeeds when the default ChainSubmit permission request fails", async () => {
            // No `requestChainSubmitPermissionFn` override → the default adapter
            // (`defaultRequestChainSubmitPermission`) calls host's real
            // `requestPermission`, which returns `err` outside a container. The
            // adapter unwraps that and throws; the connect step catches it
            // (warn, non-fatal — see Step 5) so `connect()` still resolves.
            const productPubkey = new Uint8Array(32).fill(0x55);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
            });
            const provider = new HostProvider({
                maxRetries: 1,
                dappName: "my-cli",
                loadAccountsProvider: loadProvider(mockProvider),
                // requestChainSubmitPermission defaults to true; no Fn override.
            });

            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toHaveLength(1);
            }
        });

        test("connect with dappName resolves to [] when the identifier isn't registered", async () => {
            // `DomainNotValid` is permanent — degrade to read-only at once, no
            // retry, so consumers can drive the explicit signing paths.
            const mockProvider = createMockProvider({
                shouldReject: true,
                error: {
                    tag: "Domain",
                    value: { tag: "V1", value: { tag: "DomainNotValid", value: undefined } },
                },
            });
            const provider = new HostProvider({
                maxRetries: 3,
                retryDelay: 0,
                dappName: "not-registered",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value).toEqual([]);
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(1);
        });

        test("connect with dappName surfaces + retries an unclassified rejection", async () => {
            // The asymmetry this fixes: the dappName branch used to degrade to
            // [] on ANY failure, so a timeout looked exactly like an
            // unregistered identifier and connect() reported success with no
            // accounts and nothing to prompt another try.
            const mockProvider = createMockProvider({ shouldReject: true, error: "Rejected" });
            const provider = new HostProvider({
                maxRetries: 3,
                retryDelay: 0,
                dappName: "not-registered",
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(false);
            expect(mockProvider.getProductAccount).toHaveBeenCalledTimes(3);
        });

        test("connect resolves to [] when neither productAccount nor dappName is set", async () => {
            // Caller asked us to pick accounts with no hints. We can't, so
            // resolve with an empty list rather than throwing.
            const mockProvider = createMockProvider({});
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toEqual([]);
            }
        });

        test("getProductAccountSigner delegates to the host accounts provider", async () => {
            const rawAccounts: RawAccountTest[] = [
                { publicKey: new Uint8Array(32).fill(0xaa), name: "Alice" },
            ];
            const mockProvider = createMockProvider({ accounts: rawAccounts });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
            });
            await provider.connect();

            // Path 1: HostProvider.getProductAccountSigner(...)
            const account = {
                dotNsIdentifier: "test.dot",
                derivationIndex: 0,
                publicKey: rawAccounts[0].publicKey,
            };
            provider.getProductAccountSigner(account, { txExtVersion: 1 });
            expect(mockProvider.getProductAccountSigner).toHaveBeenLastCalledWith(account, {
                txExtVersion: 1,
            });

            // Path 2: getSigner() returned from HostProvider.getProductAccount(...)
            const productAccountResult = await provider.getProductAccount("test.dot", 0);
            expect(productAccountResult.ok).toBe(true);
            if (productAccountResult.ok) {
                productAccountResult.value.getSigner();
                expect(mockProvider.getProductAccountSigner).toHaveBeenLastCalledWith(
                    expect.anything(),
                );
            }
        });

        test("disconnect is idempotent", () => {
            const provider = new HostProvider();
            provider.disconnect();
            provider.disconnect();
        });

        test("type is 'host'", () => {
            const provider = new HostProvider();
            expect(provider.type).toBe("host");
        });

        test("onAccountsChange adds and removes listener", () => {
            const provider = new HostProvider();
            const cb = () => {};
            const unsub = provider.onAccountsChange(cb);
            expect(typeof unsub).toBe("function");
            unsub();
        });

        test("productAccount populates name via getUserId by default and skips the legacy fetch", async () => {
            const productPubkey = new Uint8Array(32).fill(0xcc);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
                primaryUsername: "alice",
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot", derivationIndex: 0 },
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toHaveLength(1);
                expect(result.value[0].publicKey).toEqual(productPubkey);
                expect(result.value[0].source).toBe("host");
                expect(result.value[0].name).toBe("alice");
                result.value[0].getSigner();
                expect(mockProvider.getProductAccountSigner).toHaveBeenLastCalledWith(
                    expect.objectContaining({
                        dotNsIdentifier: "myapp.dot",
                        derivationIndex: 0,
                    }),
                );
            }
            expect(mockProvider.getProductAccount).toHaveBeenCalledWith("myapp.dot", 0);
            expect(mockProvider.getUserId).toHaveBeenCalled();
            expect(mockProvider.getLegacyAccounts).not.toHaveBeenCalled();
        });

        test("productAccount with requestName:false skips getUserId (no identity prompt) and leaves name null", async () => {
            // Opt-out: `getUserId` triggers a host identity-permission prompt,
            // so apps that don't render the name set `requestName: false`.
            const productPubkey = new Uint8Array(32).fill(0xab);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
                primaryUsername: "alice",
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toHaveLength(1);
                expect(result.value[0].publicKey).toEqual(productPubkey);
                expect(result.value[0].name).toBeNull();
            }
            expect(mockProvider.getProductAccount).toHaveBeenCalledWith("myapp.dot", 0);
            expect(mockProvider.getUserId).not.toHaveBeenCalled();
            expect(mockProvider.getLegacyAccounts).not.toHaveBeenCalled();
        });

        test("productAccount survives getUserId failure (name stays null, connect still succeeds)", async () => {
            const productPubkey = new Uint8Array(32).fill(0xee);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
            });
            // Force getUserId to reject — connect must still succeed with name=null.
            mockProvider.getUserId.mockReturnValue({
                match: async (
                    _onOk: (v: { primaryUsername: string }) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => onErr({ tag: "PermissionDenied" }),
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot" },
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value[0].name).toBeNull();
            }
        });

        test("getUserId() retrieves the primary username after a connect that opted out of the name fetch", async () => {
            // The escape hatch for `requestName: false`: connect without the
            // prompt (name=null), then fetch the name lazily later — e.g. when
            // a profile screen needs to display it.
            const productPubkey = new Uint8Array(32).fill(0xa1);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
                primaryUsername: "alice",
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
            });
            const connectResult = await provider.connect();
            expect(connectResult.ok).toBe(true);
            if (connectResult.ok) expect(connectResult.value[0].name).toBeNull();
            // Not fetched during connect...
            expect(mockProvider.getUserId).not.toHaveBeenCalled();

            // ...but reachable on demand afterwards.
            const userId = await provider.getUserId();
            expect(userId.ok).toBe(true);
            if (userId.ok) expect(userId.value.primaryUsername).toBe("alice");
            expect(mockProvider.getUserId).toHaveBeenCalledTimes(1);
        });

        test("getUserId() returns HostUnavailableError before connect", async () => {
            const provider = new HostProvider({ maxRetries: 1 });
            const result = await provider.getUserId();
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(HostUnavailableError);
        });

        test("getUserId() surfaces a host rejection as HostRejectedError", async () => {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0xa2), name: undefined }],
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
            });
            await provider.connect();
            // After connect, force the host to reject the on-demand fetch.
            mockProvider.getUserId.mockReturnValue({
                match: async (
                    _onOk: (v: { primaryUsername: string }) => unknown,
                    onErr: (e: unknown) => unknown,
                ) => onErr({ tag: "v1", value: { tag: "GetUserIdErr::PermissionDenied" } }),
            });
            const result = await provider.getUserId();
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(HostRejectedError);
        });

        test("productAccount option succeeds when host has no legacy accounts (regression: signer 0.5.0 NoAccountsError)", async () => {
            // Without the option, this scenario returned `err(NoAccountsError)`
            // before any product-account fetch could happen — breaking every
            // product-only app whose host doesn't surface legacy accounts.
            const productPubkey = new Uint8Array(32).fill(0xdd);
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: productPubkey, name: undefined }],
            });
            // Force the legacy path to look empty if it were ever consulted.
            mockProvider.getLegacyAccounts.mockReturnValue({
                match: async (
                    onOk: (v: RawAccountTest[]) => unknown,
                    _onErr: (e: unknown) => unknown,
                ) => onOk([]),
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "playground.dot" },
            });
            const result = await provider.connect();

            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value).toHaveLength(1);
                expect(result.value[0].publicKey).toEqual(productPubkey);
            }
        });
    });

    describe("HostProvider ring VRF keys", () => {
        test("lists a key and forwards its opaque handle to alias and proof calls", async () => {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0xa2), name: undefined }],
            });
            const keyHandle = {
                dotNsIdentifier: "people.dot",
                derivationIndex: { tag: "Index", value: 0 },
            } as unknown as RingVrfKeyHandle;
            const ring: RingLocation = {
                chainId: "0x01",
                junctions: [{ tag: "PalletInstance", value: 67 }],
            };
            mockProvider.listRingVrfKeys.mockReturnValue({
                match: async (
                    onOk: (value: RegisteredRingVrfKey[]) => unknown,
                    _onErr: (error: unknown) => unknown,
                ) => onOk([{ handle: keyHandle, rings: [ring] }]),
            });
            const provider = new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn: grantPermission(),
                productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
            });
            await provider.connect();

            const index = 0;
            const registered = await provider.registerRingVrfKey(index, ring);
            expect(registered.ok).toBe(true);
            expect(mockProvider.registerRingVrfKey).toHaveBeenCalledWith(index, ring);
            if (registered.ok) {
                expect(registered.value).toEqual(new Uint8Array([3, 4]));
            }

            const listed = await provider.listRingVrfKeys("people.dot", "Anonymized");
            expect(listed.ok).toBe(true);
            expect(mockProvider.listRingVrfKeys).toHaveBeenCalledWith("people.dot", "Anonymized");
            if (!listed.ok) return;

            const context: ProductProofContext = {
                productId: "myapp.dot",
                suffix: { tag: "Index", value: 0 },
            };
            await provider.getProductAccountAlias(listed.value[0].handle, context, ring);
            expect(mockProvider.getProductAccountAlias).toHaveBeenCalledWith(
                keyHandle,
                context,
                ring,
            );

            const message = new Uint8Array([1, 2, 3]);
            await provider.createRingVRFProof(listed.value[0].handle, context, ring, message);
            expect(mockProvider.createRingVRFProof).toHaveBeenCalledWith(
                keyHandle,
                context,
                ring,
                message,
            );
        });
    });

    describe("HostProvider preserves the host error as cause", () => {
        // truapi's envelope for a cross-product refusal. `Domain` separates a
        // host rejection from a transport failure, and the inner tag is what a
        // consumer narrows on — see host-rust-core#373 for why NotAllowlisted
        // is the steady-state answer on this path rather than an edge case.
        const domainError = {
            tag: "Domain",
            value: { tag: "V1", value: { tag: "NotAllowlisted" } },
        };
        // Signed out. The one condition every method must agree is not a fault.
        const notConnectedError = {
            tag: "Domain",
            value: { tag: "V1", value: { tag: "NotConnected" } },
        };
        function rejectingWith(rejected: unknown) {
            return {
                match: async (
                    _onOk: (value: unknown) => unknown,
                    onErr: (error: unknown) => unknown,
                ) => onErr(rejected),
            };
        }
        const rejecting = rejectingWith(domainError);

        const keyHandle = {
            dotNsIdentifier: "people.dot",
            derivationIndex: { tag: "Index", value: 0 },
        } as unknown as RingVrfKeyHandle;
        const ring: RingLocation = {
            chainId: "0x01",
            junctions: [{ tag: "PalletInstance", value: 67 }],
        };
        const context: ProductProofContext = {
            productId: "myapp.dot",
            suffix: { tag: "Index", value: 0 },
        };

        const cases: {
            name: string;
            reject: (mock: ReturnType<typeof createMockProvider>, error?: unknown) => void;
            call: (provider: HostProvider) => Promise<Result<unknown, SignerError>>;
        }[] = [
            {
                name: "registerRingVrfKey",
                reject: (mock, error = domainError) =>
                    mock.registerRingVrfKey.mockReturnValue(rejectingWith(error)),
                call: (provider) => provider.registerRingVrfKey(0, ring),
            },
            {
                name: "listRingVrfKeys",
                reject: (mock, error = domainError) =>
                    mock.listRingVrfKeys.mockReturnValue(rejectingWith(error)),
                call: (provider) => provider.listRingVrfKeys("people.dot"),
            },
            {
                name: "getProductAccountAlias",
                reject: (mock, error = domainError) =>
                    mock.getProductAccountAlias.mockReturnValue(rejectingWith(error)),
                call: (provider) => provider.getProductAccountAlias(keyHandle, context, ring),
            },
            {
                name: "createRingVRFProof",
                reject: (mock, error = domainError) =>
                    mock.createRingVRFProof.mockReturnValue(rejectingWith(error)),
                call: (provider) =>
                    provider.createRingVRFProof(
                        keyHandle,
                        context,
                        ring,
                        new Uint8Array([1, 2, 3]),
                    ),
            },
            {
                name: "getUserId",
                reject: (mock, error = domainError) =>
                    mock.getUserId.mockReturnValue(rejectingWith(error)),
                call: (provider) => provider.getUserId(),
            },
            {
                name: "signVrf",
                reject: (mock, error = domainError) =>
                    mock.signVrf.mockReturnValue(rejectingWith(error)),
                call: (provider) =>
                    provider.signVrf(
                        { dotNsIdentifier: "myapp.dot", derivationIndex: 0 },
                        new Uint8Array([1, 2, 3]),
                        [],
                    ),
            },
            {
                name: "getProductAccount",
                reject: (mock, error = domainError) =>
                    mock.getProductAccount.mockReturnValue(rejectingWith(error)),
                call: (provider) => provider.getProductAccount("myapp.dot", 0),
            },
        ];

        test.each(cases)(
            "$name surfaces the raw tagged error as cause",
            async ({ reject, call }) => {
                const mockProvider = withAccount();
                const provider = await connectedProvider(mockProvider);
                // Reject only after connect, so the failure under test is the
                // on-demand call and not the connection itself.
                reject(mockProvider);

                const result = await call(provider);

                expect(result.ok).toBe(false);
                if (!result.ok) {
                    expect(result.error).toBeInstanceOf(HostRejectedError);
                    expect(result.error.cause).toBe(domainError);
                }
            },
        );

        test("a non-tagged rejection still yields an error with the raw value as cause", async () => {
            const mockProvider = withAccount();
            const provider = await connectedProvider(mockProvider);
            mockProvider.getUserId.mockReturnValue({
                match: async (
                    _onOk: (value: unknown) => unknown,
                    onErr: (error: unknown) => unknown,
                ) => onErr("Unknown"),
            });

            const result = await provider.getUserId();

            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error.cause).toBe("Unknown");
        });

        test("a provider that throws instead of rejecting keeps its own error", async () => {
            const mockProvider = withAccount();
            const provider = await connectedProvider(mockProvider);
            // A host predating the call leaves the method missing, so it
            // throws instead of rejecting.
            const thrown = new TypeError("signVrf is not a function");
            mockProvider.signVrf.mockImplementation(() => {
                throw thrown;
            });

            const result = await provider.signVrf(
                { dotNsIdentifier: "myapp.dot", derivationIndex: 0 },
                new Uint8Array([1, 2, 3]),
                [],
            );

            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error.cause).toBe(thrown);
        });

        test.each(cases)(
            "$name reports a signed-out host as non-transient",
            async ({ reject, call }) => {
                const mockProvider = withAccount();
                const provider = await connectedProvider(mockProvider);
                reject(mockProvider, notConnectedError);

                const result = await call(provider);

                expect(result.ok).toBe(false);
                if (!result.ok) {
                    expect(result.error).toBeInstanceOf(HostRejectedError);
                    expect((result.error as HostRejectedError).nonTransient).toBe(true);
                }
            },
        );

        test("a domain rejection that is not a signed-out state stays transient", async () => {
            const mockProvider = withAccount();
            const provider = await connectedProvider(mockProvider);
            mockProvider.createRingVRFProof.mockReturnValue(rejecting);

            const result = await provider.createRingVRFProof(
                keyHandle,
                context,
                ring,
                new Uint8Array([1, 2, 3]),
            );

            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect((result.error as HostRejectedError).nonTransient).toBe(false);
            }
        });
    });

    describe("HostProvider.signVrf", () => {
        const account = { dotNsIdentifier: "myapp.dot", derivationIndex: 0 };
        const label = new Uint8Array([1, 2, 3]);
        const items = [{ label: new Uint8Array([4]), value: new Uint8Array([5]) }];

        test("forwards the request and returns the decoded signature", async () => {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0xa2), name: undefined }],
            });
            const provider = await connectedProvider(mockProvider);

            const result = await provider.signVrf(account, label, items);

            expect(mockProvider.signVrf).toHaveBeenCalledWith(account, label, items);
            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.value.preOutput).toEqual(new Uint8Array(32).fill(0x04));
                expect(result.value.proof).toEqual(new Uint8Array(64).fill(0x05));
            }
        });

        test("returns HostUnavailableError before connect", async () => {
            const provider = new HostProvider({ maxRetries: 1 });
            const result = await provider.signVrf(account, label, items);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(HostUnavailableError);
        });

        test("surfaces a host rejection as HostRejectedError", async () => {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0xa2), name: undefined }],
            });
            const provider = await connectedProvider(mockProvider);
            mockProvider.signVrf.mockReturnValue({
                match: async (_onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) =>
                    onErr({ tag: "v1", value: { tag: "SignVrfErr::Rejected" } }),
            });

            const result = await provider.signVrf(account, label, items);

            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(HostRejectedError);
        });
    });

    describe("ChainSubmit permission request", () => {
        function providerWithPermission(
            requestChainSubmitPermissionFn: (permission: RemotePermission) => Promise<boolean>,
            extra?: Partial<HostProviderOptions>,
        ) {
            const mockProvider = createMockProvider({
                accounts: [{ publicKey: new Uint8Array(32).fill(0x01) }],
            });
            return new HostProvider({
                maxRetries: 1,
                loadAccountsProvider: loadProvider(mockProvider),
                requestChainSubmitPermissionFn,
                ...extra,
            });
        }

        test("requests the ChainSubmit permission on connect", async () => {
            const requestFn = grantPermission();
            await providerWithPermission(requestFn).connect();

            expect(requestFn).toHaveBeenCalledTimes(1);
            expect(requestFn).toHaveBeenCalledWith({ tag: "ChainSubmit", value: undefined });
        });

        test("skipped when requestChainSubmitPermission is false", async () => {
            const requestFn = grantPermission();
            await providerWithPermission(requestFn, {
                requestChainSubmitPermission: false,
            }).connect();
            expect(requestFn).not.toHaveBeenCalled();
        });

        test("deprecated requestTransactionSubmitPermission alias still controls the request", async () => {
            const requestFn = grantPermission();
            await providerWithPermission(requestFn, {
                requestTransactionSubmitPermission: false,
            }).connect();
            expect(requestFn).not.toHaveBeenCalled();
        });

        test("connect succeeds even when the permission is denied", async () => {
            const requestFn = vi
                .fn<(permission: RemotePermission) => Promise<boolean>>()
                .mockResolvedValue(false);
            const result = await providerWithPermission(requestFn).connect();
            expect(result.ok).toBe(true);
        });

        test("connect succeeds even when the permission request throws", async () => {
            const requestFn = vi
                .fn<(permission: RemotePermission) => Promise<boolean>>()
                .mockRejectedValue(new Error("host unreachable"));
            const result = await providerWithPermission(requestFn).connect();
            expect(result.ok).toBe(true);
        });

        test("a denial is logged at warn, not swallowed at debug", async () => {
            const { configure: configureLogs } = await import("@parity/product-sdk-logger");
            const warnings: string[] = [];
            // No `level` override — `warn` is the default, and `configure()` merges,
            // so any override would be irreversible from outside the logger package.
            // For the same reason the `finally` installs a noop handler rather than
            // restoring the previous one: there is no way to clear it, so every later
            // emission in this file goes to the noop. Assumes `PRODUCT_SDK_LOG` unset.
            configureLogs({
                handler: (entry) => {
                    if (entry.level === "warn") warnings.push(entry.message);
                },
            });

            try {
                const requestFn = vi
                    .fn<(permission: RemotePermission) => Promise<boolean>>()
                    .mockResolvedValue(false);
                const result = await providerWithPermission(requestFn).connect();

                expect(result.ok).toBe(true);
                expect(warnings.some((w) => w.includes("denied the ChainSubmit"))).toBe(true);
            } finally {
                configureLogs({ handler: () => {} });
            }
        });
    });

    describe("formatError", () => {
        // Direct unit tests for the helper. The previous implementation
        // collapsed any tagged-enum error to its outer tag — losing the
        // inner reason. The fix surfaces the inner Error-shape (name +
        // message) and recurses through nested tagged enums.

        test("returns a string for a primitive error", () => {
            expect(formatError("Rejected")).toBe("Rejected");
            expect(formatError(42)).toBe("42");
            expect(formatError(null)).toBe("null");
            expect(formatError(undefined)).toBe("undefined");
        });

        test("surfaces GenericError.reason when there is no tag", () => {
            expect(formatError({ reason: "boom" })).toContain("boom");
        });

        test("surfaces inner Error name + message under the outer tag", () => {
            // Simulates the exact shape the original bug produced:
            // `{ tag: "v1", value: { name: "GenericError", message: "..." } }`
            const wrapped = {
                tag: "v1",
                value: {
                    name: "GenericError",
                    message: "Unknown error: inner[tag] is not a function",
                },
            };
            const out = formatError(wrapped);
            expect(out).toContain("v1");
            expect(out).toContain("GenericError");
            expect(out).toContain("inner[tag] is not a function");
        });

        test("strips the redundant 'Error' name when the inner is a plain Error", () => {
            const wrapped = {
                tag: "v1",
                value: { name: "Error", message: "boom" },
            };
            expect(formatError(wrapped)).toBe("v1 → boom");
        });

        test("recurses through nested tagged-enum errors", () => {
            const wrapped = {
                tag: "v1",
                value: { tag: "Inner", value: { name: "NestedErr", message: "deep" } },
            };
            expect(formatError(wrapped)).toContain("v1");
            expect(formatError(wrapped)).toContain("Inner");
            expect(formatError(wrapped)).toContain("NestedErr");
            expect(formatError(wrapped)).toContain("deep");
        });

        test("returns just the outer tag when value is undefined", () => {
            expect(formatError({ tag: "PermissionDenied" })).toBe("PermissionDenied");
        });

        test("formats a primitive inner value alongside the tag", () => {
            expect(formatError({ tag: "v1", value: "code-42" })).toBe("v1 (code-42)");
        });

        test("serializes an object payload instead of printing [object Object]", () => {
            // The nesting of a product-account rejection that logged as
            // "Domain → V1 → Unknown ([object Object])"; the payload itself is illustrative.
            const wrapped = {
                tag: "Domain",
                value: { tag: "V1", value: { tag: "Unknown", value: { code: 7, detail: "x" } } },
            };
            expect(formatError(wrapped)).toBe('Domain → V1 → Unknown ({"code":7,"detail":"x"})');
        });

        test("surfaces a reason payload under a tag", () => {
            const wrapped = {
                tag: "V1",
                value: { tag: "Unknown", value: { reason: "no account" } },
            };
            expect(formatError(wrapped)).toBe("V1 → Unknown → no account");
        });

        test("serializes a tagless object without reason or message", () => {
            expect(formatError({ code: 3 })).toBe('{"code":3}');
        });

        test("renders bigints and bytes in a payload, and cuts cycles", () => {
            const payload: Record<string, unknown> = { n: 1n, b: new Uint8Array([1, 2]) };
            payload.self = payload;
            expect(formatError({ tag: "v1", value: payload })).toBe(
                'v1 ({"n":"1","b":"0x0102","self":"[repeated]"})',
            );
        });

        test("prints a shared object once, then as repeated", () => {
            const shared = { k: 1 };
            expect(formatError({ tag: "v1", value: { a: shared, b: shared } })).toBe(
                'v1 ({"a":{"k":1},"b":"[repeated]"})',
            );
        });

        test("elides a long payload", () => {
            const out = formatError({ tag: "v1", value: { s: "a".repeat(2000) } });
            expect(out).toBe(`v1 ({"s":"${"a".repeat(494)}…)`);
        });

        test("shows only the head of a long byte array, so later fields survive", () => {
            const bytes = new Uint8Array(1000).fill(0xab);
            const out = formatError({ tag: "v1", value: { blob: bytes, reason_code: 9 } });
            expect(out).toBe(`v1 ({"blob":"0x${"ab".repeat(64)}…(1000 B)","reason_code":9})`);
        });

        test("keeps the message of an Error nested in a payload", () => {
            const payload = {
                stage: "derive",
                cause: new Error("no root key", { cause: { code: 3 } }),
            };
            expect(formatError({ tag: "v1", value: payload })).toBe(
                'v1 ({"stage":"derive","cause":{"name":"Error","message":"no root key","cause":{"code":3}}})',
            );
        });

        test("keeps the own fields of an Error nested in a payload, ahead of its cause", () => {
            // Cause last: a long one would otherwise push `code` past the cut.
            const rpcError = Object.assign(new Error("rate limited", { cause: { retry: true } }), {
                code: -32005,
                data: { retryAfter: 2 },
            });
            expect(formatError({ tag: "v1", value: { error: rpcError } })).toBe(
                'v1 ({"error":{"name":"Error","message":"rate limited","code":-32005,"data":{"retryAfter":2},"cause":{"retry":true}}})',
            );
        });
    });

    describe("isNonTransientHostError", () => {
        test("matches NotConnected at the outer tag", () => {
            expect(isNonTransientHostError({ tag: "NotConnected" })).toBe(true);
        });

        test("matches DomainNotValid (unregistered dotNS identifier)", () => {
            expect(isNonTransientHostError({ tag: "DomainNotValid" })).toBe(true);
            expect(
                isNonTransientHostError({
                    tag: "Domain",
                    value: { tag: "V1", value: { tag: "DomainNotValid" } },
                }),
            ).toBe(true);
        });

        test("matches NotConnected nested inside a versioned envelope", () => {
            expect(isNonTransientHostError({ tag: "v1", value: { tag: "NotConnected" } })).toBe(
                true,
            );
            expect(
                isNonTransientHostError({
                    tag: "Domain",
                    value: { tag: "V1", value: { tag: "NotConnected" } },
                }),
            ).toBe(true);
        });

        test("does not match transient / other errors", () => {
            expect(isNonTransientHostError({ tag: "PermissionDenied" })).toBe(false);
            // Deliberate: `Rejected` (user declined the prompt) is NOT non-transient
            // — a re-prompt can succeed, so it should still surface/retry.
            expect(isNonTransientHostError({ tag: "Rejected" })).toBe(false);
            expect(isNonTransientHostError({ tag: "v1", value: { reason: "flaky" } })).toBe(false);
            expect(isNonTransientHostError({ reason: "boom" })).toBe(false);
            expect(isNonTransientHostError("NotConnected")).toBe(false); // bare string, not tagged
            expect(isNonTransientHostError(undefined)).toBe(false);
        });
    });
}
