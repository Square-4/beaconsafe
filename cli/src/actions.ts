import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  loadDeployment,
  loadSecrets,
  saveDeployment,
  type DeploymentManifest,
  type TxRecord,
} from './config.js';
import { hexToBytes, signUnpause, signVeto } from './pq.js';
import {
  ContractCallError,
  explorerContractUrl,
  invokeWrite,
  normalizeBytesHex,
  server,
  simulateRead,
} from './stellar.js';

export interface VaultLiveState {
  name: string;
  lane: 'canary' | 'stable';
  address: string;
  explorerUrl: string;
  version: number;
  feeBps: number;
  healthy: boolean;
  totalDeposited: string;
  depositors: number;
  userBalance: string;
  initialDeposit: string;
  error?: string;
}

export interface ProposalLiveState {
  id: string;
  label: string;
  newWasm: string;
  prevStableWasm: string;
  createdAt: number;
  eta: number;
  status: string;
}

export interface FleetSnapshot {
  fetchedAt: string;
  latestLedger: number;
  latestLedgerCloseTime: number;
  protocolVersion: number;
  beaconsafeId: string;
  beaconsafeExplorerUrl: string;
  minDelaySecs: number;
  wasmHashes: DeploymentManifest['wasmHashes'];
  pqGuardianAlgo: string;
  pqGuardianPublicKeyPreview: string;
  controller: {
    admin: string;
    canaryWasm: string;
    stableWasm: string;
    stablePrevWasm: string;
    paused: boolean;
    pqLocked: boolean;
    pqNonce: string;
    activeProposalId: string;
    proposalCount: string;
    vaultCount: number;
    canaryTagLabel: string;
    stableTagLabel: string;
  };
  vaults: VaultLiveState[];
  proposals: ProposalLiveState[];
  txHistory: TxRecord[];
  smokeCheck: {
    canaryHealthy: boolean;
    stableHealthy: boolean;
    allStableOnSameVersion: boolean;
    maxFeeBpsSeen: number;
    summary: string;
  };
}

export function classifyWasm(hash: string, wasmHashes: DeploymentManifest['wasmHashes']): string {
  const lower = hash.toLowerCase();
  if (lower === wasmHashes.vaultV1.toLowerCase()) return 'v1 (0.25% fee)';
  if (lower === wasmHashes.vaultV2Healthy.toLowerCase()) return 'v2-healthy (0.15% fee)';
  if (lower === wasmHashes.vaultV2Buggy.toLowerCase()) return 'v2-buggy (95% fee)';
  return `custom (${lower.slice(0, 10)}...)`;
}

function normalizeStatus(raw: unknown): string {
  if (Array.isArray(raw) && raw.length > 0) return String(raw[0]);
  if (raw === 0 || raw === 0n) return 'CanaryActive';
  if (raw === 1 || raw === 1n) return 'Promoted';
  if (raw === 2 || raw === 2n) return 'VetoedByPq';
  if (raw === 3 || raw === 3n) return 'Aborted';
  return String(raw);
}

function appendTx(manifest: DeploymentManifest, rec: TxRecord): void {
  manifest.txHistory.unshift(rec);
  manifest.txHistory = manifest.txHistory.slice(0, 50);
  saveDeployment(manifest);
}

export async function getFleetSnapshot(): Promise<FleetSnapshot> {
  const manifest = loadDeployment();
  const [ledgerInfo, stateRaw, proposalsRaw] = await Promise.all([
    server.getLatestLedger(),
    simulateRead<Record<string, unknown>>(manifest.beaconsafeId, 'get_state', [], manifest.adminPublicKey),
    simulateRead<Array<Record<string, unknown>>>(manifest.beaconsafeId, 'get_proposals', [], manifest.adminPublicKey),
  ]);

  const canaryWasm = normalizeBytesHex(stateRaw.canary_wasm);
  const stableWasm = normalizeBytesHex(stateRaw.stable_wasm);
  const stablePrevWasm = normalizeBytesHex(stateRaw.stable_prev_wasm);

  const vaultStates = await Promise.all(
    manifest.vaults.map(async (v): Promise<VaultLiveState> => {
      try {
        const info = await simulateRead<Record<string, unknown>>(v.address, 'info', [], manifest.adminPublicKey);
        const bal = await simulateRead<bigint>(
          v.address,
          'balance_of',
          [new Address(manifest.userPublicKey).toScVal()],
          manifest.adminPublicKey,
        );
        return {
          name: String(info.name ?? v.name),
          lane: v.lane,
          address: v.address,
          explorerUrl: explorerContractUrl(v.address),
          version: Number(info.version ?? 0),
          feeBps: Number(info.fee_bps ?? 0),
          healthy: Boolean(info.healthy),
          totalDeposited: String(info.total_deposited ?? '0'),
          depositors: Number(info.depositors ?? 0),
          userBalance: String(bal ?? '0'),
          initialDeposit: v.initialDeposit,
        };
      } catch (err) {
        // No answer from the network says nothing about the vault's health.
        if (!(err instanceof ContractCallError)) throw err;
        return {
          name: v.name,
          lane: v.lane,
          address: v.address,
          explorerUrl: explorerContractUrl(v.address),
          version: 0,
          feeBps: 0,
          healthy: false,
          totalDeposited: '0',
          depositors: 0,
          userBalance: '0',
          initialDeposit: v.initialDeposit,
          error: err.message,
        };
      }
    }),
  );

  const canaryVaults = vaultStates.filter((v) => v.lane === 'canary');
  const stableVaults = vaultStates.filter((v) => v.lane === 'stable');
  const canaryHealthy = canaryVaults.every((v) => v.healthy && !v.error);
  const stableHealthy = stableVaults.every((v) => v.healthy && !v.error);
  const stableVersions = new Set(stableVaults.map((v) => `${v.version}:${v.feeBps}`));
  const maxFeeBpsSeen = Math.max(0, ...vaultStates.map((v) => v.feeBps));

  let summary = 'all lanes healthy';
  if (!canaryHealthy && stableHealthy) {
    summary = 'canary failed health check (fee_bps > 500); stable lane isolated';
  } else if (!stableHealthy) {
    summary = 'stable lane failed health check; rollback recommended';
  }

  const proposals: ProposalLiveState[] = (proposalsRaw ?? [])
    .map((p) => ({
      id: String(p.id),
      label: String(p.label),
      newWasm: normalizeBytesHex(p.new_wasm),
      prevStableWasm: normalizeBytesHex(p.prev_stable_wasm),
      createdAt: Number(p.created_at),
      eta: Number(p.eta),
      status: normalizeStatus(p.status),
    }))
    .reverse();

  return {
    fetchedAt: new Date().toISOString(),
    latestLedger: Number(ledgerInfo.sequence),
    latestLedgerCloseTime: Number(ledgerInfo.closeTime),
    protocolVersion: Number(ledgerInfo.protocolVersion),
    beaconsafeId: manifest.beaconsafeId,
    beaconsafeExplorerUrl: explorerContractUrl(manifest.beaconsafeId),
    minDelaySecs: manifest.minDelaySecs,
    wasmHashes: manifest.wasmHashes,
    pqGuardianAlgo: manifest.pqGuardianAlgo,
    pqGuardianPublicKeyPreview: `${manifest.pqGuardianPublicKeyHex.slice(0, 10)}...${manifest.pqGuardianPublicKeyHex.slice(-8)} (1,312 B)`,
    controller: {
      admin: String(stateRaw.admin),
      canaryWasm,
      stableWasm,
      stablePrevWasm,
      paused: Boolean(stateRaw.paused),
      pqLocked: Boolean(stateRaw.pq_locked),
      pqNonce: String(stateRaw.pq_nonce ?? '0'),
      activeProposalId: String(stateRaw.active_proposal_id ?? '0'),
      proposalCount: String(stateRaw.proposal_count ?? '0'),
      vaultCount: Number(stateRaw.vault_count ?? 0),
      canaryTagLabel: classifyWasm(canaryWasm, manifest.wasmHashes),
      stableTagLabel: classifyWasm(stableWasm, manifest.wasmHashes),
    },
    vaults: vaultStates,
    proposals,
    txHistory: manifest.txHistory,
    smokeCheck: {
      canaryHealthy,
      stableHealthy,
      allStableOnSameVersion: stableVersions.size <= 1,
      maxFeeBpsSeen,
      summary,
    },
  };
}

/** True if the local keys belong to the fleet in deployments/testnet.json. */
export function signerReady(): boolean {
  try {
    return Keypair.fromSecret(loadSecrets().adminSecret).publicKey() === loadDeployment().adminPublicKey;
  } catch {
    return false;
  }
}

export async function proposeUpgrade(variant: 'buggy' | 'healthy'): Promise<{ proposalId: string; record: TxRecord }> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  const targetWasm = variant === 'buggy' ? manifest.wasmHashes.vaultV2Buggy : manifest.wasmHashes.vaultV2Healthy;
  const label = variant === 'buggy' ? 'v2-buggy (95% fee regression)' : 'v2-healthy (0.15% fee upgrade)';

  const { value, record } = await invokeWrite(
    admin,
    manifest.beaconsafeId,
    'propose_canary_upgrade',
    [
      new Address(admin.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(hexToBytes(targetWasm))),
      nativeToScVal(label, { type: 'string' }),
    ],
    `propose_canary:${variant}`,
  );
  appendTx(manifest, record);
  return { proposalId: String(value), record };
}

export async function pqVetoCanary(proposalId?: string): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const relayer = Keypair.fromSecret(secrets.relayerSecret);
  const state = await simulateRead<Record<string, unknown>>(manifest.beaconsafeId, 'get_state', [], manifest.adminPublicKey);
  const pid = BigInt(proposalId ?? String(state.active_proposal_id));
  if (pid === 0n) {
    throw new Error('No active canary proposal to veto.');
  }
  const prop = await simulateRead<Record<string, unknown>>(
    manifest.beaconsafeId,
    'get_proposal',
    [nativeToScVal(pid, { type: 'u64' })],
    manifest.adminPublicKey,
  );
  const nonce = BigInt(String(state.pq_nonce ?? '0'));
  const revertWasm = normalizeBytesHex(prop.prev_stable_wasm);

  // Sign with the ML-DSA-44 guardian key and relay from an unprivileged account.
  const sig = signVeto(secrets.pqGuardianSecretKeyHex, manifest.beaconsafeId, pid, nonce, revertWasm);
  const { record } = await invokeWrite(
    relayer,
    manifest.beaconsafeId,
    'veto_canary_pq',
    [
      nativeToScVal(pid, { type: 'u64' }),
      nativeToScVal(nonce, { type: 'u64' }),
      xdr.ScVal.scvBytes(Buffer.from(sig)),
    ],
    `veto_canary_pq:p${pid}`,
  );
  appendTx(manifest, record);
  return record;
}

export async function pqUnpause(): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const relayer = Keypair.fromSecret(secrets.relayerSecret);
  const state = await simulateRead<Record<string, unknown>>(manifest.beaconsafeId, 'get_state', [], manifest.adminPublicKey);
  const nonce = BigInt(String(state.pq_nonce ?? '0'));
  const stableWasm = normalizeBytesHex(state.stable_wasm);

  const sig = signUnpause(secrets.pqGuardianSecretKeyHex, manifest.beaconsafeId, nonce, stableWasm);
  const { record } = await invokeWrite(
    relayer,
    manifest.beaconsafeId,
    'unpause_pq',
    [
      nativeToScVal(nonce, { type: 'u64' }),
      xdr.ScVal.scvBytes(Buffer.from(sig)),
    ],
    `unpause_pq:n${nonce}`,
  );
  appendTx(manifest, record);
  return record;
}

export async function tryAdminUnpauseExpectingReject(): Promise<{ rejected: boolean; message: string }> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  try {
    await invokeWrite(
      admin,
      manifest.beaconsafeId,
      'unpause_admin',
      [new Address(admin.publicKey()).toScVal()],
      'unpause_admin',
    );
    return { rejected: false, message: 'Admin unpaused controller (no PQ lock was active).' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { rejected: true, message: msg };
  }
}

export async function adminAbortCanary(proposalId?: string): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  const state = await simulateRead<Record<string, unknown>>(manifest.beaconsafeId, 'get_state', [], manifest.adminPublicKey);
  const pid = BigInt(proposalId ?? String(state.active_proposal_id));
  if (pid === 0n) throw new Error('No active canary proposal to abort.');
  const { record } = await invokeWrite(
    admin,
    manifest.beaconsafeId,
    'admin_rollback_canary',
    [new Address(admin.publicKey()).toScVal(), nativeToScVal(pid, { type: 'u64' })],
    `admin_rollback_canary:p${pid}`,
  );
  appendTx(manifest, record);
  return record;
}

export async function promoteToStable(proposalId?: string): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  const state = await simulateRead<Record<string, unknown>>(manifest.beaconsafeId, 'get_state', [], manifest.adminPublicKey);
  const pid = BigInt(proposalId ?? String(state.active_proposal_id));
  if (pid === 0n) throw new Error('No active canary proposal to promote.');
  const { record } = await invokeWrite(
    admin,
    manifest.beaconsafeId,
    'promote_to_stable',
    [new Address(admin.publicKey()).toScVal(), nativeToScVal(pid, { type: 'u64' })],
    `promote_to_stable:p${pid}`,
  );
  appendTx(manifest, record);
  return record;
}

export async function emergencyRollbackStable(): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  const { record } = await invokeWrite(
    admin,
    manifest.beaconsafeId,
    'emergency_rollback_stable',
    [new Address(admin.publicKey()).toScVal()],
    'emergency_rollback_stable',
  );
  appendTx(manifest, record);
  return record;
}

export async function unpauseAdmin(): Promise<TxRecord> {
  const manifest = loadDeployment();
  const secrets = loadSecrets();
  const admin = Keypair.fromSecret(secrets.adminSecret);
  const { record } = await invokeWrite(
    admin,
    manifest.beaconsafeId,
    'unpause_admin',
    [new Address(admin.publicKey()).toScVal()],
    'unpause_admin',
  );
  appendTx(manifest, record);
  return record;
}
