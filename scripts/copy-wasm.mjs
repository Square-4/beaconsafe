// After `stellar contract build`: put the fresh WASMs where `npm run deploy` reads them.
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const name of ['beaconsafe', 'vault_v1', 'vault_v2_healthy', 'vault_v2_buggy']) {
  const file = `${name}.wasm`;
  copyFileSync(path.join(root, 'target/wasm32v1-none/release', file), path.join(root, 'deployments/wasm', file));
}
