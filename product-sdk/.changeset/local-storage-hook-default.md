---
"@parity/product-sdk": patch
---

`useLocalStorage` no longer reads the key over and over when its default is written inline as an object or array, as in `useLocalStorage("list", [])`. A changed default now shows without another read, and an inline object or array default is a new value on each render, so hoist or memoize it if an effect depends on it. When overlapping writes all fail, `error` is the failure of the one called last, in `useLocalStorageString` too.
