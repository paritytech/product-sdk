# Product SDK

TypeScript SDK for building applications on Polkadot, with typed APIs for chain interaction, transactions, signing, contracts, storage, identity, and host environments.

> The following is a prototype, reference implementation, and proof-of-concept. This open source code is provided for research, experimentation, and developer education only. This code has not been audited, is actively experimental, and may contain bugs, vulnerabilities, or incomplete features. Use at your own risk.

## Documentation

- [Start building with Product SDK](https://docs.polkadot.com/apps/product-sdk/)
- [API reference](https://paritytech.github.io/product-sdk/)

This repository contains the `@parity/product-sdk` family of packages and tooling.

| Package | Description |
|---------|-------------|
| `@parity/product-sdk` | Unified umbrella package — re-exports all modules |
| `@parity/product-sdk-chain-client` | Multi-chain Polkadot API client with typed access to Asset Hub, Bulletin, and other chains |
| `@parity/product-sdk-tx` | Transaction submission, lifecycle watching, and dev signers |
| `@parity/product-sdk-signer` | Multi-provider signer manager — Host API and dev accounts |
| `@parity/product-sdk-contracts` | Typed contract interactions on Polkadot Asset Hub |
| `@parity/product-sdk-cloud-storage` | Upload and retrieve data via Cloud Storage (currently backed by the Polkadot Bulletin Chain) |
| `@parity/product-sdk-statement-store` | Publish/subscribe client for the Polkadot Statement Store |
| `@parity/product-sdk-merchant` | Take Polkadot Pay payments as a merchant: payment links, Statement Store topics, and decrypting the payment |
| `@parity/product-sdk-individuality` | Read a person's personhood state, usernames, and the game and its prize draws, sign up for a game, and dispatch calls under a person origin |
| `@parity/product-sdk-nfts` | Read Scarcity collections and item catalogues, the claims a player holds, what a claim reveals, and verified artwork |
| `@parity/product-sdk-cash-conversion` | Convert an asset on Asset Hub into CASH on People, and back |
| `@parity/product-sdk-keys` | Hierarchical key derivation, session keys, and sr25519 product-account derivation |
| `@parity/product-sdk-local-storage` | Key-value local storage with automatic host/browser backend detection |
| `@parity/product-sdk-host` | Host container detection and storage access for Desktop/Mobile |
| `@parity/product-sdk-renderer` | Check a renderer tree against the protocol before it reaches a device |
| `@parity/product-sdk-react-renderer` | Author those trees in JSX, for a product already using React |
| `@parity/product-sdk-address` | SS58/H160 address encoding, validation, and conversion |
| `@parity/product-sdk-crypto` | Cryptographic primitives — encryption, key derivation, NaCl |
| `@parity/product-sdk-descriptors` | PAPI-generated chain descriptors for Polkadot ecosystem |
| `@parity/product-sdk-logger` | Structured, namespace-filtered logging |
| `@parity/product-sdk-utils` | Encoding utilities and token formatting |

See [product-sdk/README.md](./product-sdk/README.md) for installation, development, and E2E testing.

## Claude Code Plugin

This repo doubles as a [Claude Code](https://docs.anthropic.com/en/docs/claude-code) plugin marketplace. The plugin ships skills that teach Claude Code how to use the `@parity/product-sdk` packages — chain connections, transactions, contracts, cloud storage, statement store, Pocket cards, utilities, and end-to-end app scaffolding.

### Install

```
/plugin marketplace add paritytech/product-sdk
/plugin install product-sdk@paritytech
/reload-plugins
```

The `/reload-plugins` step (or restarting Claude Code) is required to load the skills into your current session.

### Verify

```bash
claude plugin list                    # should show product-sdk@paritytech enabled
claude plugin details product-sdk     # shows all 12 skills + projected token cost
```

Or open a new Claude Code session and ask "build me a Polkadot app" — the `product-sdk:product-sdk-app-builder` skill should fire automatically.

### Skills included

| Skill | Use when |
|-------|----------|
| `product-sdk-app-builder` | Scaffolding a new Polkadot app or dApp end-to-end |
| `product-sdk-chain-connection` | Connecting to a chain, querying state, choosing preset vs BYOD descriptors |
| `product-sdk-transactions` | Submitting transactions, managing signers, key derivation |
| `product-sdk-contracts` | Smart contract calls on Asset Hub (PolkaVM/Solidity) |
| `product-sdk-cloud-storage` | CID-based upload/retrieve via Cloud Storage |
| `product-sdk-statement-store` | Publish/subscribe on the Polkadot Statement Store |
| `product-sdk-merchant` | Taking a Polkadot Pay payment: payment link, topic, decrypting and checking the payment |
| `product-sdk-individuality` | Personhood / membership state reads, the account to username read, the game and its prize draws, the account and lite sign-up paths, the two-transaction lite bind flow, full-personhood registration, ring-VRF proof contexts and ring locations, and the person, lite-alias and score-participant origin extensions |
| `product-sdk-nfts` | Scarcity collections and item catalogues, the claims a player holds with the proof a mint spends, what a claim reveals through `previewClaim`, and verified artwork |
| `product-sdk-pocket-cards` | Pocket cards: building a face, checking it, and drawing it from a worker |
| `product-sdk-profile` | The avatar a person publishes under their dotNS name: reading it, loading it from Bulletin through the host, and the read-rewrite-prepare-submit-verify recipe to set or clear it |
| `product-sdk-utilities` | Addresses, crypto, encoding, token formatting, logging |
| `migrating-to-product-sdk` | Porting an existing codebase from legacy stacks |

Skills live under [`product-sdk/skills/`](./product-sdk/skills/) and are auto-discovered by Claude Code at install time.

## License

[Apache-2.0](./LICENSE)

