---
"@parity/product-sdk": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-react-renderer": minor
"@parity/product-sdk-renderer": minor
"@parity/product-sdk-reputation": minor
"@parity/product-sdk-terminal": minor
---

**Pair with a truapi 0.34.0 host.** `@parity/truapi` moves from `^0.33.0` to `^0.34.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `4bc9188c850e3b8c` to `8a3547dc87865cf2`, so the schema a product speaks no longer matches a host still on 0.33.0. Every host surface has to move in the same window.
