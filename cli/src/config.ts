import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const DEPLOYMENT_PATH = path.join(REPO_ROOT, 'deployments', 'testnet.json');
export const DEMO_LOG_PATH = path.join(REPO_ROOT, 'deployments', 'demo-run.json');
export const SECRETS_PATH = path.join(REPO_ROOT, '.secrets', 'testnet-keys.local.json');
// Committed, so a demo run needs no Rust. After changing a contract: scripts/copy-wasm.mjs
export const WASM_DIR = path.join(REPO_ROOT, 'deployments', 'wasm');

export const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';
export const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
export const EXPLORER_BASE = 'https://stellar.expert/explorer/testnet';
export const MIN_DELAY_SECS = Number(process.env.BEACONSAFE_MIN_DELAY_SECS ?? '25');

export const PQ_CONTEXT_STR = 'beaconsafe-pq-guardian-v1';
export const PQ_ACTION_VETO = 1;
export const PQ_ACTION_UNPAUSE = 2;

export interface TxRecord {
  label: string;
  hash: string;
  ledger: number;
  url: string;
  timestamp: string;
}

export interface DeployedVault {
  name: string;
  lane: 'canary' | 'stable';
  address: string;
  initialDeposit: string;
  deployTxHash: string;
  depositTxHash: string;
}

export interface DeploymentManifest {
  network: 'testnet';
  protocolVersion: number;
  rpcUrl: string;
  explorerBase: string;
  deployedAt: string;
  minDelaySecs: number;
  beaconsafeId: string;
  beaconsafeDeployTxHash: string;
  adminPublicKey: string;
  userPublicKey: string;
  relayerPublicKey: string;
  pqGuardianPublicKeyHex: string; // public ML-DSA-44 verifying key (1,312 bytes)
  pqGuardianAlgo: 'ML-DSA-44 (FIPS 204 / CAP-87)';
  wasmHashes: {
    beaconsafe: string;
    vaultV1: string;
    vaultV2Healthy: string;
    vaultV2Buggy: string;
  };
  vaults: DeployedVault[];
  txHistory: TxRecord[];
}

export interface LocalSecrets {
  adminSecret: string;
  userSecret: string;
  relayerSecret: string;
  pqGuardianSecretKeyHex: string;
  pqGuardianPublicKeyHex: string;
}

export function loadDeployment(): DeploymentManifest {
  if (!fs.existsSync(DEPLOYMENT_PATH)) {
    throw new Error(`Missing ${DEPLOYMENT_PATH}. Run "npm run deploy --prefix cli" first.`);
  }
  return JSON.parse(fs.readFileSync(DEPLOYMENT_PATH, 'utf8')) as DeploymentManifest;
}

export function saveDeployment(manifest: DeploymentManifest): void {
  fs.mkdirSync(path.dirname(DEPLOYMENT_PATH), { recursive: true });
  fs.writeFileSync(DEPLOYMENT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

export function loadSecrets(): LocalSecrets {
  if (!fs.existsSync(SECRETS_PATH)) {
    throw new Error(`Missing ${SECRETS_PATH}. Run "npm run deploy --prefix cli" to generate local Testnet keys.`);
  }
  return JSON.parse(fs.readFileSync(SECRETS_PATH, 'utf8')) as LocalSecrets;
}

export function saveSecrets(secrets: LocalSecrets): void {
  fs.mkdirSync(path.dirname(SECRETS_PATH), { recursive: true });
  fs.writeFileSync(SECRETS_PATH, JSON.stringify(secrets, null, 2) + '\n', 'utf8');
}
