---
"@parity/product-sdk": minor
"@parity/product-sdk-host": minor
"@parity/product-sdk-local-storage": minor
---

`useLocalStorage` and `useLocalStorageString` now follow their key. On a host that keeps storage per wallet (truapi 0.35 and later), a sign-in, sign-out or wallet switch shows the new wallet's value, or the default when it has none, where the hooks kept showing the previous wallet's. A change made elsewhere in the app shows too. For code outside React, `app.localStorage`, the store `createLocalKvStore` returns and `getHostLocalStorage()` gain `subscribe(key, onValue)`, which gives the current value and then each change. It is optional in the types, so a storage you implement yourself still fits without it.
