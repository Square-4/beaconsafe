import { Account, Address, Contract, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

export interface TxRecord {
  label: string;
  hash: string;
  ledger: number;
  url: string;
  timestamp: string;
}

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
  wasmHashes: {
    beaconsafe: string;
    vaultV1: string;
    vaultV2Healthy: string;
    vaultV2Buggy: string;
  };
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

/** Everything public about one fleet. */
export interface Manifest {
  rpcUrl: string;
  explorerBase: string;
  minDelaySecs: number;
  beaconsafeId: string;
  adminPublicKey: string;
  userPublicKey: string;
  pqGuardianPublicKeyHex: string;
  pqGuardianAlgo: string;
  wasmHashes: FleetSnapshot['wasmHashes'];
  vaults: Array<{ name: string; lane: 'canary' | 'stable'; address: string; initialDeposit: string }>;
  txHistory: TxRecord[];
}

export function bytesHex(val: unknown): string {
  if (val instanceof Uint8Array) {
    return Array.from(val, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return String(val ?? '');
}

function classify(hash: string, hashes: FleetSnapshot['wasmHashes']): string {
  const lower = hash.toLowerCase();
  if (lower === hashes.vaultV1.toLowerCase()) return 'v1 (0.25% fee)';
  if (lower === hashes.vaultV2Healthy.toLowerCase()) return 'v2-healthy (0.15% fee)';
  if (lower === hashes.vaultV2Buggy.toLowerCase()) return 'v2-buggy (95% fee)';
  return `custom (${lower.slice(0, 10)}...)`;
}

function normalizeStatus(raw: unknown): string {
  if (raw === 0 || raw === 0n) return 'CanaryActive';
  if (raw === 1 || raw === 1n) return 'Promoted';
  if (raw === 2 || raw === 2n) return 'VetoedByPq';
  if (raw === 3 || raw === 3n) return 'Aborted';
  return String(raw);
}

/** The contract itself failed, as opposed to the network not answering. */
class ContractCallError extends Error {}

export async function simRead<T>(
  srv: rpc.Server,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  pubKey: string,
): Promise<T> {
  const acct = new Account(pubKey, '0');
  const tx = new TransactionBuilder(acct, {
    fee: '100',
    networkPassphrase: 'Test SDF Network ; September 2015',
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractCallError(sim.error);
  }
  return (sim.result?.retval ? scValToNative(sim.result.retval) : null) as T;
}

/** Set once the local server has answered. From then on its fleet is the one to
 *  show, and never the bundled one, which may be a different fleet. */
let hasLocalApi = false;
const NO_SERVER = 'the local server does not answer, is npm run demo still running?';

export async function fetchSnapshot(): Promise<{
  snapshot: FleetSnapshot;
  interactive: boolean;
  source: 'local-api' | 'direct-rpc';
}> {
  const isStaticHost =
    typeof window !== 'undefined' &&
    (window.location.hostname.endsWith('github.io') || window.location.protocol === 'file:');

  if (!isStaticHost) {
    // Anything but JSON means there is no local server behind the page.
    const data = await fetch('/api/snapshot')
      .then((resp) => resp.json())
      .catch(() => null);
    if (data?.snapshot) {
      hasLocalApi = true;
      return {
        snapshot: data.snapshot as FleetSnapshot,
        interactive: Boolean(data.interactiveSignerReady),
        source: 'local-api',
      };
    }
    if (data?.error) hasLocalApi = true;
    if (hasLocalApi) throw new Error(data?.error ?? NO_SERVER);
  }

  const mResp = await fetch('./testnet.json');
  if (!mResp.ok) {
    throw new Error('Could not reach /api/snapshot or bundled testnet.json.');
  }
  return { interactive: false, source: 'direct-rpc', snapshot: await readFleet((await mResp.json()) as Manifest) };
}

export async function readFleet(manifest: Manifest): Promise<FleetSnapshot> {
  const srv = new rpc.Server(manifest.rpcUrl, { allowHttp: false });
  const srcKey = manifest.adminPublicKey || Keypair.random().publicKey();

  const userScVal = new Address(manifest.userPublicKey).toScVal();
  const [ledgerInfo, stateRaw, proposalsRaw, vaults] = await Promise.all([
    srv.getLatestLedger(),
    simRead<Record<string, unknown>>(srv, manifest.beaconsafeId, 'get_state', [], srcKey),
    simRead<Array<Record<string, unknown>>>(srv, manifest.beaconsafeId, 'get_proposals', [], srcKey),
    Promise.all(
      manifest.vaults.map(async (v): Promise<VaultLiveState> => {
        try {
          const [info, bal] = await Promise.all([
            simRead<Record<string, unknown>>(srv, v.address, 'info', [], srcKey),
            simRead<bigint>(srv, v.address, 'balance_of', [userScVal], srcKey),
          ]);
          return {
            name: String(info.name ?? v.name),
            lane: v.lane,
            address: v.address,
            explorerUrl: `${manifest.explorerBase}/contract/${v.address}`,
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
            explorerUrl: `${manifest.explorerBase}/contract/${v.address}`,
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
    ),
  ]);

  const canaryWasm = bytesHex(stateRaw.canary_wasm);
  const stableWasm = bytesHex(stateRaw.stable_wasm);
  const stablePrevWasm = bytesHex(stateRaw.stable_prev_wasm);
  const canaryVaults = vaults.filter((v) => v.lane === 'canary');
  const stableVaults = vaults.filter((v) => v.lane === 'stable');
  const canaryHealthy = canaryVaults.every((v) => v.healthy && !v.error);
  const stableHealthy = stableVaults.every((v) => v.healthy && !v.error);

  return {
    fetchedAt: new Date().toISOString(),
    latestLedger: Number(ledgerInfo.sequence),
    latestLedgerCloseTime: Number(ledgerInfo.closeTime),
    protocolVersion: Number(ledgerInfo.protocolVersion),
    beaconsafeId: manifest.beaconsafeId,
    beaconsafeExplorerUrl: `${manifest.explorerBase}/contract/${manifest.beaconsafeId}`,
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
      canaryTagLabel: classify(canaryWasm, manifest.wasmHashes),
      stableTagLabel: classify(stableWasm, manifest.wasmHashes),
    },
    vaults,
    proposals: (proposalsRaw ?? [])
      .map((p) => ({
        id: String(p.id),
        label: String(p.label),
        newWasm: bytesHex(p.new_wasm),
        prevStableWasm: bytesHex(p.prev_stable_wasm),
        createdAt: Number(p.created_at),
        eta: Number(p.eta),
        status: normalizeStatus(p.status),
      }))
      .reverse(),
    txHistory: manifest.txHistory ?? [],
    smokeCheck: {
      canaryHealthy,
      stableHealthy,
      allStableOnSameVersion: new Set(stableVaults.map((v) => `${v.version}:${v.feeBps}`)).size <= 1,
      maxFeeBpsSeen: Math.max(0, ...vaults.map((v) => v.feeBps)),
      summary: !canaryHealthy && stableHealthy
        ? 'ALERT: Canary failed invariant check (fee_bps > 500); production vaults remain isolated and healthy.'
        : !stableHealthy
          ? 'CRITICAL: Production vault failed invariant check; trigger emergency rollback.'
          : 'All canary and production vaults healthy.',
    },
  };
}

export async function runAction(action: string, body: Record<string, unknown> = {}): Promise<FleetSnapshot> {
  const resp = await fetch(`/api/action/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({ error: NO_SERVER }));
  if (!resp.ok || !data.ok) {
    throw new Error(data.error ?? `Action ${action} failed (${resp.status})`);
  }
  return data.snapshot as FleetSnapshot;
}
