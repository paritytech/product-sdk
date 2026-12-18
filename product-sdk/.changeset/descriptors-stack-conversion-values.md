---
"@parity/product-sdk-descriptors": minor
"@parity/product-sdk": minor
---

`@parity/product-sdk-descriptors/stacks` exports three more values of each environment's stack: `STACK_PARA_IDS`, the parachain id of its `AssetHub` and `People` chains; `STACK_PAYMENT_ASSETS`, the asset a wallet pays in, by chain, pallet and id; and `STACK_COINAGE`, the chain and pallet instance Coinage runs on. The build fails on a stack that lacks one of them.
