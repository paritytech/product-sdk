// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { getHostLocalStorage } from "@parity/product-sdk-host";
import type { HostLocalStorage } from "@parity/product-sdk-host";

import type { LocalKvStore, LocalKvStoreOptions } from "./types.js";

function prefixer(prefix?: string): (key: string) => string {
    return prefix ? (key) => `${prefix}:${key}` : (key) => key;
}

// A failed host call rejects with the host's error. Only a missing key reads as
// null, so a caller can tell it apart from a read that failed.
function createHostBackend(
    hostLocalStorage: HostLocalStorage,
    applyPrefix: (key: string) => string,
): LocalKvStore {
    const store: LocalKvStore = {
        async get(key) {
            const value = await hostLocalStorage.readString(applyPrefix(key));
            // The host decodes a missing key as "".
            return value || null;
        },

        async set(key, value) {
            await hostLocalStorage.writeString(applyPrefix(key), value);
        },

        async remove(key) {
            await hostLocalStorage.clear(applyPrefix(key));
        },

        async getJSON<T>(key: string): Promise<T | null> {
            const value = await hostLocalStorage.readJSON(applyPrefix(key));
            return (value ?? null) as T | null;
        },

        async setJSON(key, value) {
            await hostLocalStorage.writeJSON(applyPrefix(key), value);
        },
    };
    if (hostLocalStorage.subscribe) {
        store.subscribe = (key, onValue) => {
            const subscription = hostLocalStorage.subscribe?.(applyPrefix(key), (bytes) =>
                // As `get` does, an empty string reads as a missing key.
                onValue((bytes && new TextDecoder().decode(bytes)) || null),
            );
            return () => subscription?.unsubscribe();
        };
    }
    return store;
}

/**
 * Create a key-value store.
 *
 * Uses the host localStorage when inside a container. The SDK is designed
 * to run exclusively inside a host container.
 *
 * @throws {Error} If host storage is unavailable (not inside a container).
 */
export async function createLocalKvStore(options?: LocalKvStoreOptions): Promise<LocalKvStore> {
    const applyPrefix = prefixer(options?.prefix);

    // Explicit host storage takes precedence
    if (options?.hostLocalStorage) {
        return createHostBackend(options.hostLocalStorage, applyPrefix);
    }

    // Auto-detect host storage
    const hostStorage = await getHostLocalStorage();
    if (!hostStorage) {
        throw new Error(
            "Host storage unavailable. Ensure you are running inside a host container (Polkadot Browser / Desktop).",
        );
    }

    return createHostBackend(hostStorage, applyPrefix);
}

if (import.meta.vitest) {
    const { test, expect, describe, vi } = import.meta.vitest;
    const { createFakeHostLocalStorage } = await import("./testing.js");

    function mockHostStorage(): HostLocalStorage & { data: Map<string, unknown> } {
        const data = new Map<string, unknown>();
        return {
            data,
            async readString(key) {
                return (data.get(key) as string) ?? "";
            },
            async writeString(key, value) {
                data.set(key, value);
                return undefined;
            },
            async readJSON(key) {
                return data.get(key) ?? null;
            },
            async writeJSON(key, value) {
                data.set(key, value);
                return undefined;
            },
            async readBytes(key) {
                return (data.get(key) as Uint8Array | undefined) ?? undefined;
            },
            async writeBytes(key, value) {
                data.set(key, value);
                return undefined;
            },
            async clear(key) {
                data.delete(key);
                return undefined;
            },
        };
    }

    describe("host backend", () => {
        test("routes through host storage", async () => {
            const host = mockHostStorage();
            const kv = createHostBackend(host, (k) => k);
            await kv.set("key", "val");
            expect(await kv.get("key")).toBe("val");
        });

        test("getJSON/setJSON routes through host", async () => {
            const host = mockHostStorage();
            const kv = createHostBackend(host, (k) => k);
            await kv.setJSON("obj", { x: 42 });
            expect(await kv.getJSON("obj")).toEqual({ x: 42 });
        });

        test("get rejects with the host error when the read fails", async () => {
            const host = mockHostStorage();
            host.readString = async () => {
                throw new Error("host error");
            };
            const kv = createHostBackend(host, (k) => k);
            await expect(kv.get("key")).rejects.toThrow("host error");
        });

        test("getJSON rejects with the host error when the read fails", async () => {
            const host = mockHostStorage();
            host.readJSON = async () => {
                throw new Error("host error");
            };
            const kv = createHostBackend(host, (k) => k);
            await expect(kv.getJSON("key")).rejects.toThrow("host error");
        });

        test("prefix applied to host keys", async () => {
            const host = mockHostStorage();
            const kv = createHostBackend(host, prefixer("app"));
            await kv.set("key", "val");
            expect(host.data.get("app:key")).toBe("val");
        });

        test("subscribe passes the prefixed key's text on, and a store without it has none", async () => {
            const host = createFakeHostLocalStorage({ seed: { "app:key": "a" } });
            const values: (string | null)[] = [];
            const kv = createHostBackend(host, prefixer("app"));
            const stop = kv.subscribe?.("key", (value) => values.push(value));
            await Promise.resolve();
            await kv.set("key", "b");
            await kv.set("key", "");
            await kv.set("key", "c");
            await kv.remove("key");
            stop?.();
            await kv.set("key", "d");
            expect(values).toEqual(["a", "b", null, "c", null]);
            expect(createHostBackend(mockHostStorage(), prefixer()).subscribe).toBeUndefined();
        });

        test("get returns null for missing key (empty string from host)", async () => {
            const host = mockHostStorage();
            const kv = createHostBackend(host, (k) => k);
            // host.readString returns "" for missing keys, should normalize to null
            expect(await kv.get("missing")).toBeNull();
        });

        test("getJSON returns null for missing key (undefined from host)", async () => {
            const host = mockHostStorage();
            const kv = createHostBackend(host, (k) => k);
            expect(await kv.getJSON("missing")).toBeNull();
        });

        test("set rejects with the host error when the write fails", async () => {
            const host = mockHostStorage();
            host.writeString = async () => {
                throw new Error("quota");
            };
            const kv = createHostBackend(host, (k) => k);
            await expect(kv.set("key", "val")).rejects.toThrow("quota");
        });

        test("setJSON rejects with the host error when the write fails", async () => {
            const host = mockHostStorage();
            host.writeJSON = async () => {
                throw new Error("quota");
            };
            const kv = createHostBackend(host, (k) => k);
            await expect(kv.setJSON("key", { a: 1 })).rejects.toThrow("quota");
        });

        test("remove rejects with the host error when the clear fails", async () => {
            const host = mockHostStorage();
            host.clear = async () => {
                throw new Error("fail");
            };
            const kv = createHostBackend(host, (k) => k);
            await expect(kv.remove("key")).rejects.toThrow("fail");
        });
    });

    describe("createLocalKvStore", () => {
        test("uses explicit hostLocalStorage when provided", async () => {
            const host = mockHostStorage();
            const kv = await createLocalKvStore({ hostLocalStorage: host, prefix: "test" });
            await kv.set("k", "v");
            expect(host.data.get("test:k")).toBe("v");
        });

        test("throws when host storage unavailable", async () => {
            const hostMod = await import("@parity/product-sdk-host");
            vi.spyOn(hostMod, "getHostLocalStorage").mockResolvedValue(null);
            try {
                await expect(createLocalKvStore({ prefix: "app" })).rejects.toThrow(
                    /Host storage unavailable/,
                );
            } finally {
                vi.restoreAllMocks();
            }
        });

        test("auto-detects host storage when available", async () => {
            const host = mockHostStorage();
            const hostMod = await import("@parity/product-sdk-host");
            vi.spyOn(hostMod, "getHostLocalStorage").mockResolvedValue(host);
            try {
                const kv = await createLocalKvStore({ prefix: "auto" });
                await kv.set("k", "v");
                expect(host.data.get("auto:k")).toBe("v");
            } finally {
                vi.restoreAllMocks();
            }
        });
    });
}
