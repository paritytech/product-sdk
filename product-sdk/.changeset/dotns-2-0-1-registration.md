---
"@parity/product-sdk": minor
---

`prepareDotNsRegistration` works again, on dotNS 1.1.0 and 2.0.1: it builds the six-field `Registration` the registrar controller takes, where the four-field one it sent before reverted on every network. `maxPrice` defaults to the quoted price and can be passed in the arguments, `pricingVersion` is read from `PopRules`, and the result carries both. The quote is the owner's price whoever pays, and no longer reads `PopRules.transferFloor`, which `register` never charged and dotNS 2.0.1 removed. On a deployment declaring dotNS 2.0.1 or later, `isDotNsAvailable` reports a name under a live governance grant as unavailable and `prepareDotNsRegistration` fails with `NameReserved` before the commit. `discoverDotNsAddresses` and `verifyDotNsAddresses` now work on a network whose `DotnsGateway.DispatcherAddress` stores the PoP controller itself. Error messages and docs spell the name `dotNS`.
