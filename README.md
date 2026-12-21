# beaconsafe

Live read-only Testnet inspector: https://square-4.github.io/beaconsafe/

Canary rollout controller for Stellar CAP-85 (`ContractExecutable::ExternalRef`) contract fleets, with a timelocked promote step, single-tx rollback, and an ML-DSA-44 (CAP-87) veto key.

CAP-85 lets a contract fleet share one owner-managed WASM hash via `ExternalRef`. Updating that ref upgrades every follower contract on its next call. That is convenient for factory deployments, but a bad release or leaked admin key hits the whole fleet at once.

`beaconsafe` splits a fleet into two tags:

- `canary`: receives proposed WASM hashes first.
- `stable`: stays on the previous hash until the timelock passes without a veto.

If the canary breaks an invariant, a separate post-quantum guardian key (`ML-DSA-44`, FIPS 204) can sign a veto over `(action, contract_id, proposal_id, nonce, revert_wasm)` with domain context `beaconsafe-pq-guardian-v1`. Any relayer can submit the signature. The contract verifies it with `env.crypto().ml_dsa_44_verify`, reverts `canary`, sets `paused = true`, and sets `pq_locked = true` so the Ed25519 admin key cannot unpause or promote.

## Screenshots

Buggy v2 staged on `canary` (95.00% fee regression). `stable` vaults stay on v1 (0.25%):

![Canary failed while stable lane stayed on v1](docs/screenshots/02-canary-isolated-red.png)

After an ML-DSA-44 veto reverts `canary` and sets `pq_locked`:

![PQ lock active after veto](docs/screenshots/03-pq-locked.png)

After unpausing, staging healthy v2, waiting out the timelock, and promoting in one tx:

![All four vaults running v2-healthy](docs/screenshots/01-fleet-healthy-v2.png)

## Testnet deployment (protocol 30)

Addresses and tx hashes are stored in `deployments/testnet.json`.

| Contract | Address | Lane |
| --- | --- | --- |
| `beaconsafe` | [`CAK7GQQI2GFZJ23VF5RH4BJMRL2XMZKE5J6TCFAG2PJ3VNEWBIQAADVI`](https://stellar.expert/explorer/testnet/contract/CAK7GQQI2GFZJ23VF5RH4BJMRL2XMZKE5J6TCFAG2PJ3VNEWBIQAADVI) | controller |
| `canary-01` | [`CBRWTFCGCVVLQ5CHVNVTLUCFHHTILRH4V7QUIA4VC6LP7DSY7AQG5XIZ`](https://stellar.expert/explorer/testnet/contract/CBRWTFCGCVVLQ5CHVNVTLUCFHHTILRH4V7QUIA4VC6LP7DSY7AQG5XIZ) | `canary` |
| `prod-alpha` | [`CAP4TN4SXWH34HD7TBLCZRY2OPS2TYF2SR2GNRFHD6HJMLDKOMZSXPRL`](https://stellar.expert/explorer/testnet/contract/CAP4TN4SXWH34HD7TBLCZRY2OPS2TYF2SR2GNRFHD6HJMLDKOMZSXPRL) | `stable` |
| `prod-beta` | [`CCJ4QHWVXRVY5WKZ4H52WPHC2LOJW52HRVFZZ4FV4PHHGWT5P46NT6DL`](https://stellar.expert/explorer/testnet/contract/CCJ4QHWVXRVY5WKZ4H52WPHC2LOJW52HRVFZZ4FV4PHHGWT5P46NT6DL) | `stable` |
| `prod-gamma` | [`CB5W2KQKEU2T4YIX4L4MKHPX7KZ3SE2B3G3Y54W7OT4ES7AD756TXJWY`](https://stellar.expert/explorer/testnet/contract/CB5W2KQKEU2T4YIX4L4MKHPX7KZ3SE2B3G3Y54W7OT4ES7AD756TXJWY) | `stable` |

Uploaded WASM hashes:

- `beaconsafe.wasm`: `d28f06491ee7e9273385f999e0be7dab0d5dbc08580205c821275aa5bdec29a7`
- `vault_v1.wasm` (0.25% withdraw fee): `7451c0d97633816d02f9f8a5fc27eb5f9abb0d57543b1ac54c879546b226d796`
- `vault_v2_healthy.wasm` (0.15% withdraw fee): `80488890cdf7a01c850fe5a700316c412c7e7b22788b1857e8f1783142c473db`
- `vault_v2_buggy.wasm` (95.00% withdraw fee, `health_check() == false`): `380bf4ebf6989c8149dfdada223259daf1fd0f27c4a323949d3b317d67820640`

Sample transactions from `deployments/demo-run.json` and `deployments/testnet.json`:

- Stage `v2-buggy` on `canary` (ledger 6347813): `cd92833e266063481c0362cf624fe165910213c6442b6cb949cb5444590ea3b2`
- ML-DSA-44 veto & revert `canary` (ledger 6347815): `9664c00b703e21ef9b239a392c011dcdf0a09fb76163dee04979d5c9e88cda9c`
- `unpause_admin` rejected while `pq_locked`: `Error(Contract, #3)` (`PqLockActive`)
- ML-DSA-44 unpause with nonce 1 (ledger 6347817): `666168f50a88fd8c2d4cd8cd0a1d328c76e440d5d6fdfa57dfc5cd9c85f6b994`
- Stage `v2-healthy` on `canary` (ledger 6347818): `bd666ecebd8929b5c7ba19128c3893741afbaf9c86f325dd1b9d6bf04664134e`
- Early `promote_to_stable` rejected: `Error(Contract, #7)` (`TimelockActive`)
- Atomic promote to `stable` (ledger 6347826): `00b91e6f9fa7b109137cf3c1c9bbb9c284d1d17e117f6e1a7a2345e69799926b`
- Emergency rollback of both lanes to v1 (ledger 6347953): `1e499ac413af50f9b8cb3f80186dd635a19d9d26e41a39ef428164ab502c72f1`

## Layout

- `contracts/beaconsafe`: controller contract (`soroban-sdk 30.1.0`) and integration tests (`src/test.rs`, using `ml-dsa 0.1.3`)
- `contracts/vault-v1`, `vault-v2-healthy`, `vault-v2-buggy`: minimal vault contracts storing per-user balances and fee parameters
- `cli`: TypeScript scripts (`@stellar/stellar-sdk 17.5.0`, `@noble/post-quantum 0.8.0`) and a localhost-only API (`127.0.0.1:4177`)
- `web`: React + Vite UI that reads Testnet RPC directly when no local signer is present
- `deployments`: public Testnet manifest and run log

## How to run

Requires Rust (`wasm32v1-none` target) and `stellar-cli` 30.x for building/testing contracts, and Node.js 20+ for `cli` and `web`.

Build and test the contracts:

```bash
stellar contract build
cargo test --workspace
```

Open the web UI against the existing Testnet deployment (read-only if `.secrets/testnet-keys.local.json` does not exist):

```bash
npm install --prefix cli
npm install --prefix web
npm run demo
```

Then open `http://127.0.0.1:5173`.

Deploy a fresh fleet on Testnet and run the full lifecycle script:

```bash
npm run deploy --prefix cli
npm run demo:cli
```

Generated Testnet keys are saved to `.secrets/testnet-keys.local.json` (gitignored).

## Notes

- The demo vaults track integer balances in contract storage and do not move real SAC tokens.
- `MIN_DELAY_FLOOR_SECS` is set to `10` (Testnet deployed with `25`) so testing timelock expiry does not take a day. Production deployments should use a much longer delay.
- Admin is a single Ed25519 address and the guardian is a single ML-DSA-44 key; for real funds put admin behind a multisig/DAO contract and keep the guardian key offline or in a KMS.
- Unaudited hackathon code for Testnet use.

## License

MIT
