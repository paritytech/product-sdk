---
"@parity/product-sdk": minor
"@parity/product-sdk-auth": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-react-renderer": minor
"@parity/product-sdk-renderer": minor
"@parity/product-sdk-reputation": minor
"@parity/product-sdk-terminal": minor
---

**Pair with a truapi 0.34.0 host.** `@parity/truapi` moves from `^0.33.0` to `^0.34.0`. The codec version stays at 3, but `TRUAPI_WIRE_SCHEMA_HASH` moves from `4bc9188c850e3b8c` to `8a3547dc87865cf2`, so the schema a product speaks no longer matches a host still on 0.33.0. Every host surface has to move in the same window.

Text takes four more styles, `HeadlineMedium`, `HeadlineSmall`, `TitleExtraLarge` and `TitleLarge`, and `validateFace` accepts them.

- `isInsideContainer` is true inside an iframe or with an injected `__HOST_API_TRANSPORT__`; `__HOST_API_PORT__` and `__HOST_WEBVIEW_MARK__` no longer count.
- `registerRoom` takes truapi 0.34's room: its `icon` is an `ImageSource` and its `config` has no `reportSeen`, since the host reports `Seen` itself when the product keeps the messages.
- Signing requests no longer carry `contacts`.
- The terminal adapter hands the core the stack as a build config (`*.build.json`, version 1) and its descriptor, with the reserved-values policy inside the config.
- On a stack whose TLD isn't `dot` (Paseo), a `.dot` product id is the stack's `<name>.<tld>` product: its product accounts are new addresses to fund, and data stored under the `.dot` id is not read. The terminal adapter and auth client resolve a `.dot` `appId` or `productId` this way.
