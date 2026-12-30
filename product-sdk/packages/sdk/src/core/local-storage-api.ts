// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The one adapter from a {@link LocalKvStore} to the SDK's {@link LocalStorageApi}.
 *
 * Both `createApp` (host-backed store) and `createFakeApp` (in-memory store)
 * build their `localStorage` through here, so the shipped adapter and the test
 * fake cannot drift — which is exactly how `clear()` came to be a no-op in
 * production while the fake emptied (#344). The in-source test below drives one
 * assertion set through this factory over an in-memory store; anything the fake
 * exposes, the real path exposes the same way.
 */
import type { LocalKvStore } from "@parity/product-sdk-local-storage";
import type { LocalStorageApi } from "./types.js";

/** Wrap a {@link LocalKvStore} as the SDK's {@link LocalStorageApi}. */
export function createLocalStorageApi(kv: LocalKvStore): LocalStorageApi {
    return {
        get: (key) => kv.get(key),
        set: (key, value) => kv.set(key, value),
        getJSON: <T>(key: string) => kv.getJSON<T>(key),
        setJSON: <T>(key: string, value: T) => kv.setJSON(key, value),
        remove: (key) => kv.remove(key),
        // Absent, not a no-op, when the store cannot tell of changes.
        ...(kv.subscribe && { subscribe: kv.subscribe.bind(kv) }),
    };
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    /** A minimal in-memory {@link LocalKvStore}, string- and JSON-aware. */
    function memoryKvStore(): LocalKvStore {
        const store = new Map<string, string>();
        return {
            async get(key) {
                return store.get(key) ?? null;
            },
            async set(key, value) {
                store.set(key, value);
            },
            async remove(key) {
                store.delete(key);
            },
            async getJSON<T>(key: string) {
                const raw = store.get(key);
                return raw === undefined ? null : (JSON.parse(raw) as T);
            },
            async setJSON(key, value) {
                store.set(key, JSON.stringify(value));
            },
        };
    }

    describe("createLocalStorageApi", () => {
        test("round-trips strings and JSON, and remove deletes one key", async () => {
            const api = createLocalStorageApi(memoryKvStore());

            await api.set("k", "v");
            await api.setJSON("o", { n: 1 });
            expect(await api.get("k")).toBe("v");
            expect(await api.getJSON("o")).toEqual({ n: 1 });
            expect(await api.get("missing")).toBeNull();

            await api.remove("k");
            expect(await api.get("k")).toBeNull();
            // No clear-all: an untouched key stays.
            expect(await api.getJSON("o")).toEqual({ n: 1 });
        });

        test("passes a store rejection through", async () => {
            const failure = new Error("host localStorage write failed");
            const failing: LocalKvStore = {
                get: () => Promise.reject(failure),
                set: () => Promise.reject(failure),
                remove: () => Promise.reject(failure),
                getJSON: () => Promise.reject(failure),
                setJSON: () => Promise.reject(failure),
            };
            const api = createLocalStorageApi(failing);
            await expect(api.get("k")).rejects.toBe(failure);
            await expect(api.set("k", "v")).rejects.toBe(failure);
            await expect(api.getJSON("k")).rejects.toBe(failure);
            await expect(api.setJSON("k", 1)).rejects.toBe(failure);
            await expect(api.remove("k")).rejects.toBe(failure);
        });

        test("exposes exactly the LocalStorageApi surface — no clear()", () => {
            const api = createLocalStorageApi(memoryKvStore());
            const surface = ["get", "getJSON", "remove", "set", "setJSON"];
            expect(Object.keys(api).sort()).toEqual(surface);

            const subscribe = () => () => {};
            const watching = createLocalStorageApi({ ...memoryKvStore(), subscribe });
            expect(Object.keys(watching).sort()).toEqual([...surface, "subscribe"]);
        });
    });
}
