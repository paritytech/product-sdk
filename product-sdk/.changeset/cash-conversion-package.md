---
"@parity/product-sdk-cash-conversion": minor
---

`@parity/product-sdk-cash-conversion` converts an asset on Asset Hub into CASH on People, and back. It reads the network from a Trinity stack descriptor with `conversionNetwork`, keys every asset by its XCM `Location`, and asks Asset Hub with `readAssetFacts` whether an asset can be received and converted: sufficient, and pooled with the native. `chooseCashTransfer` reads which transfer moves CASH between the two chains from the runtimes' XCM trust, `priceNativeFeeIn` prices a dispatch fee in an asset, and `peopleAssetBalance` and `peopleNativeBalance` read holdings on People.
