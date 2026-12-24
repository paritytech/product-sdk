# @parity/product-sdk-tx API Reference

## Functions

### submitAndWatch

Submit a transaction and watch its lifecycle through signing, broadcasting, block inclusion, and (optionally) finalization.

```ts
function submitAndWatch(
  tx: SubmittableTransaction,
  signer: CommonSignerTxCreator,
  options?: SubmitOptions,
): Promise<Result<TxResult, TxError>>
```

**Parameters:**
- `tx` - A transaction object with `createSubmitAndWatch`. Works with raw PAPI 3 transactions and Ink SDK `AsyncTransaction` wrappers.
- `signer` - The `CommonSignerTxCreator` to use.
- `options` - Optional `SubmitOptions`.

**Returns:** `ok(TxResult)` on success. On failure, `err(TxError)` where the error is one of:
- `TxTimeoutError` - If the transaction does not reach the target state within `timeoutMs`.
- `TxDispatchError` - If the on-chain dispatch fails.
- `TxSigningRejectedError` - If the user rejects signing.

```ts
const result = await submitAndWatch(tx, signer);
if (result.ok) {
  console.log(result.value.block.hash, result.value.txHash);
} else {
  console.error(result.error);
}
```

---

### batchSubmitAndWatch

Batch multiple transactions into a single Substrate Utility batch.

```ts
function batchSubmitAndWatch(
  calls: BatchableCall[],
  api: BatchApi,
  signer: CommonSignerTxCreator,
  options?: BatchSubmitOptions,
): Promise<Result<TxResult, TxError>>
```

**Parameters:**
- `calls` - Array of transactions or raw decoded calls.
- `api` - A typed API with `tx.Utility.batch_all/batch/force_batch`.
- `signer` - The `CommonSignerTxCreator` to use.
- `options` - Optional `BatchSubmitOptions`.

**Returns:** `ok(TxResult)` on success; `err(TxError)` on failure (e.g. `TxBatchError`, `TxDispatchError`, `TxTimeoutError`, `TxSigningRejectedError`).

---

### createDevSigner

Create a `CommonSignerTxCreator` for a standard Substrate dev account.

```ts
function createDevSigner(name: DevAccountName): CommonSignerTxCreator
```

**Parameters:**
- `name` - Dev account name: `"Alice"` | `"Bob"` | `"Charlie"` | `"Dave"` | `"Eve"` | `"Ferdie"`

> **WARNING: Only for local development and testing. Never use in production.**

---

### extractTransaction

Validate an Ink SDK dry-run result and extract the submittable transaction.

```ts
function extractTransaction(result: {
  success: boolean;
  value?: unknown;
  error?: unknown;
}): Result<SubmittableTransaction, TxDryRunError>
```

Synchronous. **Returns:** `ok(SubmittableTransaction)` if the dry run succeeded; `err(TxDryRunError)` if it failed.

---

### applyWeightBuffer

Apply a safety buffer to weight estimates from a dry-run result.

```ts
function applyWeightBuffer(weight: Weight, options?: { percent?: number }): Weight
```

Default buffer: 25%.

---

### withRetry

Wrap an async function with retry logic and exponential backoff.

```ts
function withRetry<T>(fn: () => Promise<T>, options?: RetryOptions): Promise<T>
```

Only retries transient errors. Does NOT retry:
- `TxBatchError`, `TxDispatchError`, `TxSigningRejectedError`, `TxTimeoutError`

---

### ensureAccountMapped

Ensure an account's SS58 address is mapped to its H160 EVM address on-chain.

```ts
function ensureAccountMapped(
  address: string,
  signer: CommonSignerTxCreator,
  checker: MappingChecker,
  api: ReviveApi,
  options?: EnsureAccountMappedOptions,
): Promise<Result<TxResult | null, TxError>>
```

Required before EVM contract interactions on Asset Hub. Idempotent.

**Returns:** `ok(TxResult)` when a mapping transaction was submitted, `ok(null)` when the account was already mapped (no-op), or `err(TxError)` on failure.

---

## Error Classes

### TxError (base)

```ts
class TxError extends Error
```

### TxTimeoutError

```ts
class TxTimeoutError extends TxError {
  readonly timeoutMs: number;
}
```

### TxDispatchError

```ts
class TxDispatchError extends TxError {
  readonly dispatchError: unknown;
  readonly formatted: string;
  readonly txHash?: string;
  readonly block?: { hash: string; number: number; index: number };
}
```

`txHash` and `block` name the transaction that failed and the block it failed in. `submitAndWatch` sets both.

### TxSigningRejectedError

```ts
class TxSigningRejectedError extends TxError
```

### TxDryRunError

```ts
class TxDryRunError extends TxError {
  readonly raw: unknown;
  readonly formatted: string;
  readonly revertReason?: string;
}
```

### TxBatchError

```ts
class TxBatchError extends TxError
```

---

## Types

### Result

```ts
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
```

Discriminate on `.ok` before reading `.value` / `.error`.

### TxStatus

```ts
type TxStatus = "signing" | "broadcasting" | "in-block" | "finalized" | "error";
```

### TxResult

```ts
interface TxResult {
  txHash: string;
  ok: boolean;
  block: { hash: string; number: number; index: number };
  events: unknown[];
  dispatchError?: unknown;
}
```

### SubmitOptions

```ts
interface SubmitOptions {
  waitFor?: "best-block" | "finalized";
  timeoutMs?: number;
  mortalityPeriod?: number;
  onStatus?: (status: TxStatus) => void;
  txOptions?: TransactionOptions;
}
```

`txOptions` is handed to the transaction as it is. A `mortality` in it replaces the one `mortalityPeriod` sets.

### TransactionOptions

```ts
interface TransactionOptions {
  mortality?: unknown;
  asset?: unknown;
  nonce?: unknown;
  tip?: unknown;
  customSignedExtensions?: unknown;
}
```

The options polkadot-api creates a transaction with, under its own names. `asset` is the asset the fee is paid in, the chain's native token when absent. Their types are left open, since polkadot-api types them per chain and per creator.

### BatchMode

```ts
type BatchMode = "batch_all" | "batch" | "force_batch";
```

### DevAccountName

```ts
type DevAccountName = "Alice" | "Bob" | "Charlie" | "Dave" | "Eve" | "Ferdie";
```
