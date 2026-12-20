# DoraHacks Submission Kit — `BeaconSafe` (`Stellar Hacks: Full Orbit`)

> Paste these fields directly into your DoraHacks Build submission form before **Dec 30, 2026, 1:30 AM IST** (`Dec 29, 20:00 UTC`).

## Project Name
**BeaconSafe**

## Tagline (One-liner)
Timelocked canary rollouts, 1-tx atomic rollback, and post-quantum `ML-DSA-44` guardian veto for Stellar `CAP-85` (`ExternalRef`) contract fleets.

## GitHub Repository
`https://github.com/Square-4/beaconsafe`

## Live Testnet Contract IDs (Protocol 30)
- **BeaconSafe Controller:** `CAK7GQQI2GFZJ23VF5RH4BJMRL2XMZKE5J6TCFAG2PJ3VNEWBIQAADVI`
- **`canary-01` (`canary` lane):** `CBRWTFCGCVVLQ5CHVNVTLUCFHHTILRH4V7QUIA4VC6LP7DSY7AQG5XIZ`
- **`prod-alpha` (`stable` lane):** `CAP4TN4SXWH34HD7TBLCZRY2OPS2TYF2SR2GNRFHD6HJMLDKOMZSXPRL`
- **`prod-beta` (`stable` lane):** `CCJ4QHWVXRVY5WKZ4H52WPHC2LOJW52HRVFZZ4FV4PHHGWT5P46NT6DL`
- **`prod-gamma` (`stable` lane):** `CB5W2KQKEU2T4YIX4L4MKHPX7KZ3SE2B3G3Y54W7OT4ES7AD756TXJWY`

## Key Testnet Proof Transactions
1. Propose buggy `v2` (`95%` fee) on `canary` only (prod stays `v1`, `0.25%`): `cd92833e266063481c0362cf624fe165910213c6442b6cb949cb5444590ea3b2` (ledger `6347813`)
2. Unprivileged relayer submits `ML-DSA-44` PQ guardian veto (heals canary, sets `pq_locked=true`): `9664c00b703e21ef9b239a392c011dcdf0a09fb76163dee04979d5c9e88cda9c` (ledger `6347815`)
3. PQ guardian unpauses with nonce `1` (after Ed25519 admin unpause failed with `PqLockActive`): `666168f50a88fd8c2d4cd8cd0a1d328c76e440d5d6fdfa57dfc5cd9c85f6b994` (ledger `6347817`)
4. Propose healthy `v2` (`0.15%` fee) on `canary`: `bd666ecebd8929b5c7ba19128c3893741afbaf9c86f325dd1b9d6bf04664134e` (ledger `6347818`)
5. Atomic 1-tx fleet promotion to `v2` after timelock (all balances intact): `00b91e6f9fa7b109137cf3c1c9bbb9c284d1d17e117f6e1a7a2345e69799926b` (ledger `6347826`)
6. Emergency 1-tx rollback of all 4 vaults back to `v1` (via Fleet Radar UI): `1e499ac413af50f9b8cb3f80186dd635a19d9d26e41a39ef428164ab502c72f1` (ledger `6347953`)
7. Second full UI cycle (`propose #3` → `ML-DSA-44 veto` → `unpause #3` → `propose #4` → `promote #4`): `defbdb348fe6d19e43458e97d5e3f78829d4328f2c59670a440e3b8c284ed099` (ledger `6347961`) / `02cbf1e1dcadeb33011fdbde0a4af463a3dd56a97765dbca8964eb85b7da0810` (ledger `6347974`)

## Description (Markdown)
Protocol 28 (**CAP-85**) added `ContractExecutable::ExternalRef`, letting one tag upgrade hundreds or thousands of Soroban contracts atomically in a single transaction. That also creates a single-transaction blast radius: one buggy WASM release or compromised Ed25519 admin key breaks every contract in the fleet at once.

**BeaconSafe** is the first safety controller on Stellar combining **CAP-85** fleet references with **Protocol 30 CAP-87 (`ml_dsa_44_verify`)** post-quantum guardian vetoes:
- **Canary Isolation:** Upgrades land exclusively on the `canary` `ExternalRef` tag while all `stable` production vaults keep running the vetted release.
- **FIPS 204 `ML-DSA-44` Veto:** Any unprivileged relayer can deliver a 2,420-byte domain-separated `ML-DSA-44` signature (`beaconsafe-pq-guardian-v1`) to immediately roll back `canary`, pause upgrades, and enforce `pq_locked = true` — blocking even a compromised Ed25519 admin key from unpausing or promoting.
- **Timelocked Atomic Promotion & 1-Tx Rollback:** After the on-chain timelock expires without veto, `promote_to_stable` pins `stable_prev_wasm` and atomically flips every production vault in 1 transaction with zero state loss. `emergency_rollback_stable` reverts the entire fleet back to `v1` in 1 transaction.
- **Fleet Radar UI & CLI:** Live React + Vite console (`web/`) that reads Stellar Testnet RPC directly in read-only mode (zero secrets required) or drives live signed Testnet transitions via the localhost control API (`cli/src/server.ts`).

## Optional Demo Video Script (60–75s)
1. **0:00–0:15:** Show `Fleet Radar` showing all 4 vaults live on Testnet `v2` (`0.15%`, healthy) and explain the `CAP-85` 1-tx blast-radius problem.
2. **0:15–0:30:** Click **Emergency Rollback (1 tx)** → **Unpause (Admin)** → **1. Propose Buggy v2 (Canary)**. Watch `canary-01` turn **RED (`95.00%`, INVARIANT FAIL)** while `prod-alpha / beta / gamma` stay **GREEN (`0.25%`)**.
3. **0:30–0:45:** Click **2. PQ Guardian Veto (ML-DSA-44)** — canary heals to `v1` instantly and badge shows **`PQ-LOCKED (Ed25519 blocked)`**.
4. **0:45–1:05:** Click **3. Unpause via ML-DSA-44** → **4. Propose Healthy v2** → wait 25s (or click **5. Test Early Promote** to show timelock rejection!) → **5. Promote Fleet (1 tx)** — all 4 vaults jump to `v2` (`0.15%`) with balances `1000 / 2500 / 5000 / 10000` untouched.
5. **1:05–1:15:** Flash Stellar Expert links + `cargo test --workspace` (`2 passed`).
