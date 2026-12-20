# Running beaconsafe

1. Contract build and tests (offline):
   ```bash
   stellar contract build
   cargo test --workspace
   ```
2. Deployed Testnet contract IDs and transaction hashes: `deployments/testnet.json`
3. Read-only UI against Testnet RPC:
   ```bash
   npm install --prefix web
   npm run dev --prefix web
   ```
4. Deploy a fresh Testnet fleet (Friendbot keys saved under gitignored `.secrets/`):
   ```bash
   npm install --prefix cli
   npm run deploy --prefix cli
   npm run demo:cli
   ```
