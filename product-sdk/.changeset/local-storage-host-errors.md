---
"@parity/product-sdk-local-storage": minor
"@parity/product-sdk-keys": minor
"@parity/product-sdk": minor
---

A failed host call no longer looks like a successful one. `set`, `setJSON` and `remove` on the store `createLocalKvStore` returns, and on `app.localStorage`, reject with the host's error when the write fails, where they logged a warning and resolved. `get` and `getJSON` reject when the read fails, where they resolved to `null`, so `null` now only means the key is missing. `getJSON` also rejects on a stored value that isn't valid JSON, where it resolved to `null`. Code that awaits these calls without a `catch` sees the error. A `SessionKeyManager` from `@parity/product-sdk-keys` on such a store now rejects in `getOrCreate()` when the read fails, where it took the key as missing and stored a new one over it. `useLocalStorageString` reports a failed read or write in a new `error` field, as `useLocalStorage` already did, where a failed read showed the default value.
