# @parity/product-sdk-reputation

## 0.2.1

### Patch Changes

- @parity/product-sdk-contracts@0.12.1
- @parity/product-sdk-tx@0.5.14

## 0.2.0

### Minor Changes

- 9a82d4a: **Compute Honour subject ids and read many Honour scores in one request.**

  `honourSubjectId` hashes a subject, such as `{ tag: "Product", value: asProductId("chess.dot") }`, into the id the People chain keys scores by, `blake2b-256("honour/subject/product:" ++ id)`. `readHonourTallies` reads the scores of up to `MAX_HONOUR_TALLY_READ_IDS` (1000) subject ids at one block in one storage request.

### Patch Changes

- Updated dependencies [9a82d4a]
  - @parity/product-sdk-errors@0.3.0
  - @parity/product-sdk-contracts@0.12.0
  - @parity/product-sdk-tx@0.5.13

## 0.1.5

### Patch Changes

- @parity/product-sdk-contracts@0.11.12
- @parity/product-sdk-tx@0.5.12

## 0.1.4

### Patch Changes

- @parity/product-sdk-contracts@0.11.11
- @parity/product-sdk-tx@0.5.11

## 0.1.3

### Patch Changes

- @parity/product-sdk-contracts@0.11.10
- @parity/product-sdk-tx@0.5.10

## 0.1.2

### Patch Changes

- @parity/product-sdk-contracts@0.11.9
- @parity/product-sdk-tx@0.5.9

## 0.1.1

### Patch Changes

- @parity/product-sdk-contracts@0.11.8
- @parity/product-sdk-tx@0.5.8

## 0.1.0

### Minor Changes

- a413d28: Add schema-based attestation reads, writes, revocations, and Honour tally reads. Expose the package through `@parity/product-sdk/reputation`.

### Patch Changes

- @parity/product-sdk-contracts@0.11.7
- @parity/product-sdk-tx@0.5.7
