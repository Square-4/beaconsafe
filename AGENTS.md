# AGENTS.md — Verifying & Running BeaconSafe

This repository implements **BeaconSafe**: a timelocked canary rollout, rollback, and post-quantum guardian veto controller for **Stellar Protocol 28 `CAP-85` (`ContractExecutable::ExternalRef`)** contract fleets, secured with **Protocol 30 `CAP-87` (`ML-DSA-44` FIPS 204)** signature verification.

## Quick Verification Commands

1. **Run Soroban smart contract unit & security tests (no network required):**
   ```bash
   cargo test --workspace
   ```
2. **Verify WASM builds:**
   ```bash
   stellar contract build
   ```
3. **Inspect live Testnet deployment IDs & hashes:**
   - See `deployments/testnet.json` for `beaconsafe_id`, `canary_vault_id`, `prod_vault_ids`, uploaded WASM hashes, and transaction hashes verifiable on Stellar Expert Testnet.
4. **Launch Fleet Radar UI (public read-only Testnet inspector):**
   ```bash
   npm install --prefix web
   npm run dev --prefix web
   ```
5. **Run full interactive Testnet lifecycle (deploys fresh Testnet contracts using Friendbot):**
   ```bash
   npm install --prefix cli
   npm run deploy --prefix cli
   npm run demo --prefix cli
   ```
   *All generated Testnet secret keys are written only to `.secrets/testnet-keys.local.json` (gitignored). Never commit `.secrets/` or `.env`.*
