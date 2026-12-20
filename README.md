# BeaconSafe

**Timelocked canary rollouts, 1-tx atomic rollback, and post-quantum guardian veto for Stellar Protocol 28 `CAP-85` (`ContractExecutable::ExternalRef`) contract fleets.**

Built for **Stellar Hacks: Full Orbit** (December 2026) on live **Stellar Testnet (Protocol 30)**.

---

## Why This Exists

Protocol 28 (**CAP-85**) introduced `ContractExecutable::ExternalRef`, letting a single owner-managed WASM tag upgrade **hundreds or thousands of factory-deployed Soroban contracts atomically in one transaction**.

That power introduces a single point of catastrophic failure: **one buggy WASM or one compromised Ed25519 deployer key bricks or drains the entire fleet in a single ledger.**

**BeaconSafe** wraps `CAP-85` executable references in a three-layer safety shield:

1. **Isolated Canary Lane (`canary` vs `stable` `ExternalRef` tags):** New WASM hashes land *only* on the `canary` tag. Production vaults on the `stable` tag stay untouched until the upgrade passes health checks and the on-chain timelock expires.
2. **Post-Quantum Guardian Veto (Protocol 30 `CAP-87` / FIPS 204 `ML-DSA-44`):** Anyone (even an unprivileged relayer) can submit a valid 2,420-byte `ML-DSA-44` signature over the domain-separated 109-byte preimage (`b"BSV1" || action || contract_id || proposal_id || nonce || target_wasm`, context `beaconsafe-pq-guardian-v1`) to immediately roll back `canary` to `prev_stable_wasm`, pause proposals, and set `pq_locked = true`. A compromised Ed25519 admin key **cannot** unpause or promote while `pq_locked` is active.
3. **Timelocked Atomic Promotion & 1-Tx Emergency Rollback:** Once the timelock elapses without veto, `promote_to_stable` pins `stable_prev_wasm` and flips the `stable` tag so *all* production vaults upgrade atomically with persistent state intact. If a post-promotion bug appears, `emergency_rollback_stable` reverts both `stable` and `canary` in a single transaction.

---

## Live Screenshots (Stellar Testnet, Protocol 30)

### 1. Buggy `v2` Isolated to Canary (`95.00%` Fee Regression — Production Fleet Untouched)
![Canary Isolated Red vs Production Healthy](docs/screenshots/02-canary-isolated-red.png)

### 2. Post-Quantum `ML-DSA-44` Guardian Veto (Canary Healed + `PQ-LOCKED`)
![PQ Locked State After ML-DSA-44 Veto](docs/screenshots/03-pq-locked.png)

### 3. Timelocked Atomic 1-Tx Fleet Promotion (`All 4 Vaults v2 · 0.15% · Balances Intact`)
![Healthy v2 Fleet Promoted Atomically](docs/screenshots/01-fleet-healthy-v2.png)

---

## Live Stellar Testnet Deployment (Protocol 30)

All IDs and hashes below are live on **Stellar Testnet** (`https://soroban-testnet.stellar.org`, Protocol `30`) and recorded in [`deployments/testnet.json`](deployments/testnet.json).

| Contract / Artifact | Address / SHA-256 Hash | Lane / Role |
| :--- | :--- | :--- |
| **`BeaconSafe` Controller** | [`CAK7GQQI2GFZJ23VF5RH4BJMRL2XMZKE5J6TCFAG2PJ3VNEWBIQAADVI`](https://stellar.expert/explorer/testnet/contract/CAK7GQQI2GFZJ23VF5RH4BJMRL2XMZKE5J6TCFAG2PJ3VNEWBIQAADVI) | Owns `canary` & `stable` `ExternalRef` tags + `ML-DSA-44` guardian pubkey (`1,312` bytes) |
| **`canary-01`** | [`CBRWTFCGCVVLQ5CHVNVTLUCFHHTILRH4V7QUIA4VC6LP7DSY7AQG5XIZ`](https://stellar.expert/explorer/testnet/contract/CBRWTFCGCVVLQ5CHVNVTLUCFHHTILRH4V7QUIA4VC6LP7DSY7AQG5XIZ) | `canary` (`deposit = 1000`) |
| **`prod-alpha`** | [`CAP4TN4SXWH34HD7TBLCZRY2OPS2TYF2SR2GNRFHD6HJMLDKOMZSXPRL`](https://stellar.expert/explorer/testnet/contract/CAP4TN4SXWH34HD7TBLCZRY2OPS2TYF2SR2GNRFHD6HJMLDKOMZSXPRL) | `stable` (`deposit = 2500`) |
| **`prod-beta`** | [`CCJ4QHWVXRVY5WKZ4H52WPHC2LOJW52HRVFZZ4FV4PHHGWT5P46NT6DL`](https://stellar.expert/explorer/testnet/contract/CCJ4QHWVXRVY5WKZ4H52WPHC2LOJW52HRVFZZ4FV4PHHGWT5P46NT6DL) | `stable` (`deposit = 5000`) |
| **`prod-gamma`** | [`CB5W2KQKEU2T4YIX4L4MKHPX7KZ3SE2B3G3Y54W7OT4ES7AD756TXJWY`](https://stellar.expert/explorer/testnet/contract/CB5W2KQKEU2T4YIX4L4MKHPX7KZ3SE2B3G3Y54W7OT4ES7AD756TXJWY) | `stable` (`deposit = 10000`) |
| `beaconsafe.wasm` | `d28f06491ee7e9273385f999e0be7dab0d5dbc08580205c821275aa5bdec29a7` | `14,960` bytes optimized |
| `vault_v1.wasm` | `7451c0d97633816d02f9f8a5fc27eb5f9abb0d57543b1ac54c879546b226d796` | `v1` baseline (`0.25%` fee) |
| `vault_v2_healthy.wasm` | `80488890cdf7a01c850fe5a700316c412c7e7b22788b1857e8f1783142c473db` | `v2` healthy (`0.15%` fee) |
| `vault_v2_buggy.wasm` | `380bf4ebf6989c8149dfdada223259daf1fd0f27c4a323949d3b317d67820640` | `v2` regression (`95.00%` fee, breaks `health_check()`) |

### Verified End-to-End On-Chain Proof (`deployments/demo-run.json`)

Every step executed on live Stellar Testnet:

| Step | Result | On-Chain Proof |
| :--- | :--- | :--- |
| 1. Propose `v2-buggy` on `canary` | `canary-01` jumped to `v2` (`95.00%` fee, `healthy=false`); `prod-alpha/beta/gamma` stayed `v1` (`0.25%`, `healthy=true`) | [ledger 6347813](https://stellar.expert/explorer/testnet/tx/cd92833e266063481c0362cf624fe165910213c6442b6cb949cb5444590ea3b2) |
| 2. Relayer submits `ML-DSA-44` PQ veto | `canary-01` reverted to `v1` (`healthy=true`, `bal=1000`); controller set `paused=true`, `pq_locked=true`, `pq_nonce=1` | [ledger 6347815](https://stellar.expert/explorer/testnet/tx/9664c00b703e21ef9b239a392c011dcdf0a09fb76163dee04979d5c9e88cda9c) |
| 3. Compromised Ed25519 admin tries `unpause_admin` | Rejected on-chain: `Error(Contract, #3)` (`PqLockActive`) | Simulated/rejected (see `demo-run.json`) |
| 4. PQ guardian calls `unpause_pq` (nonce `1`) | Cleared `paused` & `pq_locked`, incremented `pq_nonce=2` | [ledger 6347817](https://stellar.expert/explorer/testnet/tx/666168f50a88fd8c2d4cd8cd0a1d328c76e440d5d6fdfa57dfc5cd9c85f6b994) |
| 5. Propose `v2-healthy` on `canary` | `canary-01` upgraded to `v2` (`0.15%`, `healthy=true`); prod stayed `v1` | [ledger 6347818](https://stellar.expert/explorer/testnet/tx/bd666ecebd8929b5c7ba19128c3893741afbaf9c86f325dd1b9d6bf04664134e) |
| 6. Early `promote_to_stable` before ETA | Rejected on-chain: `Error(Contract, #7)` (`TimelockActive`) | Simulated/rejected (see `demo-run.json`) |
| 7. Post-timelock atomic `promote_to_stable` | All 3 prod vaults upgraded atomically in **1 tx** to `v2` (`0.15%`, balances `2500 / 5000 / 10000` intact!) | [ledger 6347826](https://stellar.expert/explorer/testnet/tx/00b91e6f9fa7b109137cf3c1c9bbb9c284d1d17e117f6e1a7a2345e69799926b) |
| 8. Live UI replay (`emergency_rollback_stable` → `propose-buggy` → `veto_canary_pq` → `promote`) | Verified `1`-tx emergency rollback of all 4 vaults back to `v1`, second isolated canary catch (`#3`), `ML-DSA-44` veto, and second atomic promotion (`#4`) via localhost Fleet Radar UI | [rollback 6347953](https://stellar.expert/explorer/testnet/tx/1e499ac413af50f9b8cb3f80186dd635a19d9d26e41a39ef428164ab502c72f1), [veto 6347961](https://stellar.expert/explorer/testnet/tx/defbdb348fe6d19e43458e97d5e3f78829d4328f2c59670a440e3b8c284ed099), [promote 6347974](https://stellar.expert/explorer/testnet/tx/02cbf1e1dcadeb33011fdbde0a4af463a3dd56a97765dbca8964eb85b7da0810) |

---

## Architecture

```text
                        ┌─────────────────────────────────────────┐
  Ed25519 Admin Key ───►│         BeaconSafe Controller           │◄─── Unprivileged Relayer
  (propose / promote /  │   (CAP-85 executable_refs() owner)      │     carrying FIPS 204
   rollback / deploy)   │                                         │     ML-DSA-44 signature
                        │   tag "canary"  ──┐   tag "stable"  ──┐ │     (CAP-87 host verify)
                        └───────────────────┼───────────────────┼─┘
                                            ▼                   ▼
                                   ┌────────────┐   ┌─────────────────────────┐
                                   │ canary-01  │   │ prod-alpha  (bal=2500)  │
                                   │ (bal=1000) │   │ prod-beta   (bal=5000)  │
                                   └────────────┘   │ prod-gamma  (bal=10000) │
                                                    └─────────────────────────┘
```

### Repository Layout

- `contracts/beaconsafe/` — `BeaconSafe` controller (`soroban-sdk 30.1.0`, `executable_refs()`, `ContractExecutable::ExternalRef`, `ml_dsa_44_verify`, `#[contractevent]`, integration tests in `src/test.rs` using `ml-dsa 0.1.3`).
- `contracts/vault-v1/` — Baseline vault (`v1`, `0.25%` withdraw fee, `MAX_SAFE_FEE_BPS = 500`).
- `contracts/vault-v2-healthy/` — Safe upgrade (`v2`, lowers fee to `0.15%`, preserves persistent balances).
- `contracts/vault-v2-buggy/` — Simulated regression (`v2`, `95.00%` fee, breaks `health_check()` and blocks withdrawals).
- `cli/` — TypeScript deployment, full proof script, CLI (`status`, `smoke`, `propose-buggy`, `pq-veto`, `pq-unpause`, `propose-healthy`, `promote`, `rollback-stable`), and localhost-only interactive control API (`127.0.0.1:4177`) using `@stellar/stellar-sdk 17.5.0` and `@noble/post-quantum 0.8.0`.
- `web/` — **Fleet Radar** React + Vite dashboard (works both read-only directly against Testnet RPC and interactively via the local control API).
- `deployments/` — Public Testnet deployment manifest (`testnet.json`) and proof log (`demo-run.json`).

---

## How to Run

### Prerequisites

- **Rust** (`stable` + `wasm32v1-none` target) and **Stellar CLI `30.x`** (only required to rebuild/test contracts).
- **Node.js `20+`** and `npm` (for Fleet Radar UI & CLI).
- Zero API keys or secrets needed.

### 1. Run Smart Contract Tests (Offline, Real Compiled WASMs + FIPS 204 ML-DSA-44)

```bash
stellar contract build
cargo test --workspace
```

Tests verify:
- Canary isolation (`canary-01` fails invariant check while `prod-alpha/beta/gamma` remain healthy on `v1`).
- Valid `ML-DSA-44` guardian veto heals canary, sets `pq_locked = true`, blocks compromised Ed25519 `unpause_admin`, and rejects replayed nonces.
- Valid `ML-DSA-44` unpause with next nonce unlocks controller.
- On-chain timelock rejects premature promotion (`TimelockActive`), then allows atomic 1-tx fleet promotion with persistent balances intact.
- `emergency_rollback_stable` reverts all 4 contracts back to `v1` in 1 transaction with zero state loss.
- Forged/wrong-context `ML-DSA-44` signature traps inside the `CAP-87` host function.

### 2. Inspect the Live Testnet Fleet (One Command)

```bash
npm install --prefix cli && npm install --prefix web
npm run demo
```

Open `http://127.0.0.1:5173`. Without `.secrets/testnet-keys.local.json`, Fleet Radar automatically loads live state read-only straight from `https://soroban-testnet.stellar.org`.

### 3. Deploy Your Own Fresh Testnet Fleet & Replay the Full Proof

```bash
npm run deploy --prefix cli     # Funds fresh Testnet Friendbot keys in gitignored .secrets/
npm run demo:cli                # Runs all 7 steps on live Testnet & writes deployments/demo-run.json
npm run demo                    # Opens interactive Fleet Radar UI connected to localhost:4177
```

---

## Security Notes & Honest Scope

- **Demo vaults vs. production vaults:** `vault-v1`, `vault-v2-healthy`, and `vault-v2-buggy` model per-user persistent balances and fee-invariant checks without moving real SAC tokens yet, keeping the blast radius focused on `CAP-85` upgrade isolation and state preservation.
- **Demo timelock floor:** `MIN_DELAY_FLOOR_SECS = 10` (Testnet deployed with `25s`) so reviewers can test timelock expiry quickly; production fleets should pass `86400`–`259200` seconds (1–3 days).
- **No production audit:** This code is unaudited hackathon software built for Stellar Testnet.
- **Key hygiene:** Generated Testnet keys live exclusively in gitignored `.secrets/testnet-keys.local.json`. Only public addresses, contract IDs, and the public `ML-DSA-44` verifying key are committed in `deployments/testnet.json`.
- **Single-controller trust:** `BeaconSafe` demonstrates one Ed25519 admin plus one `ML-DSA-44` guardian; production protocols should wrap `admin` in a multisig/DAO contract and store the guardian seed in offline cold storage or an HSM/KMS (e.g., AWS KMS `ML_DSA_44`).

## License

MIT — Satyam Choudhary (2026)
