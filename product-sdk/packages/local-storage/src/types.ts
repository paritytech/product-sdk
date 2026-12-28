// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { HostLocalStorage } from "@parity/product-sdk-host";

/**
 * Async string local key-value store, with `getJSON`/`setJSON` for structured values. Returned by {@link createLocalKvStore}.
 *
 * Every method rejects with the host's error when the host call fails, so a failed write never
 * looks like a successful one. `get` and `getJSON` resolve to `null` only for a missing key, and
 * `getJSON` also rejects when the stored value isn't valid JSON.
 */
export interface LocalKvStore {
    /** The value under `key`, or `null` if there is none. Rejects when the host read fails. */
    get(key: string): Promise<string | null>;
    /** Stores `value` under `key`. Rejects when the host write fails. */
    set(key: string, value: string): Promise<void>;
    /** Removes `key`. Rejects when the host call fails. */
    remove(key: string): Promise<void>;
    /** The JSON value under `key`, or `null` if there is none. Rejects when the host read fails or the value isn't valid JSON. */
    getJSON<T>(key: string): Promise<T | null>;
    /** Stores `value` as JSON under `key`. Rejects when the host write fails. */
    setJSON(key: string, value: unknown): Promise<void>;
    /**
     * Calls `onValue` with the text under `key`, or `null` if there is none, then again after each
     * change. On a host that keeps storage per wallet (truapi 0.35 and later), a sign-in, sign-out
     * or wallet switch counts as one. Returns a function that stops it. If the host ends the
     * subscription, no more changes arrive. Absent on a store that cannot tell.
     */
    subscribe?(key: string, onValue: (value: string | null) => void): () => void;
}

/** Optional configuration for {@link createLocalKvStore}: a key prefix to namespace entries, or an explicit host-storage handle that overrides auto-detection. */
export interface LocalKvStoreOptions {
    /** Key prefix to namespace storage keys (e.g. "myapp" → keys become "myapp:theme"). */
    prefix?: string;
    /** Override auto-detection. When provided, routes all ops through this host storage. */
    hostLocalStorage?: HostLocalStorage;
}
