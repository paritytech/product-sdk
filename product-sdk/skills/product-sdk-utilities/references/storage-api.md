# Storage API Reference

Package: `@parity/product-sdk-local-storage`

## createLocalKvStore

```ts
function createLocalKvStore(options?: LocalKvStoreOptions): Promise<LocalKvStore>
```

Create a key-value store backed by the host's localStorage.

**Backend selection:**
1. If `options.hostLocalStorage` provided → that host storage
2. If inside a container → the host's storage
3. Otherwise → throws `Host storage unavailable`. There is no browser localStorage fallback.

## LocalKvStore Interface

```ts
interface LocalKvStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  getJSON<T>(key: string): Promise<T | null>;
  setJSON(key: string, value: unknown): Promise<void>;
  subscribe?(key: string, onValue: (value: string | null) => void): () => void;
}
```

`subscribe` calls `onValue` with the text under the key, `null` when there is none, then again after each change, and returns a function that stops it. On a host that keeps storage per wallet (truapi 0.35 and later), a sign-in, sign-out or wallet switch counts as a change. If the host ends the subscription, no more changes arrive, and nothing reports it. It is absent on a store that cannot tell. `useLocalStorage` and `useLocalStorageString` follow their key through it.

Every method rejects with the host's error when the host call fails. `get` and `getJSON` resolve to `null` only for a missing key, so a failed read is never mistaken for one. `getJSON` also rejects when the stored value isn't valid JSON.

The host keeps separate values for each wallet and for the signed-out state (hosts on truapi 0.35 and later). A sign-in, sign-out or wallet switch changes what a key returns, so read values again after one.

## LocalKvStoreOptions

```ts
interface LocalKvStoreOptions {
  prefix?: string;                    // Key prefix namespace
  hostLocalStorage?: HostLocalStorage; // Override auto-detection
}
```

## Re-exports

```ts
export type { HostLocalStorage } from "@parity/product-sdk-host";
```
