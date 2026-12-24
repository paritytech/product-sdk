---
"@parity/product-sdk": patch
---

`useLocalStorage` no longer reads the key over and over when its default is written inline as an object or array, as in `useLocalStorage("list", [])`. A changed default now shows without another read. When overlapping writes all fail, `error` is the failure of the one called last, in `useLocalStorageString` too.
