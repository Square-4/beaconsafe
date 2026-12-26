// A visitor's own fleet: the keys are made in this tab, and every step is a real Testnet transaction.
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { generateGuardianKeypair, hexToBytes, signUnpause, signVeto } from '../../cli/src/pq';
import beaconsafeWasm from '../../deployments/wasm/beaconsafe.wasm?url';
import vaultV1Wasm from '../../deployments/wasm/vault_v1.wasm?url';
import vaultV2BuggyWasm from '../../deployments/wasm/vault_v2_buggy.wasm?url';
import vaultV2HealthyWasm from '../../deployments/wasm/vault_v2_healthy.wasm?url';
import { bytesHex, simRead, type Manifest, type TxRecord } from './api';

export interface OwnFleet {
  manifest: Manifest;
  keys: { admin: string; user: string; relayer: string; guardian: string };
}

export type Result = { ok: true; tx: TxRecord; value: unknown } | { ok: false; reason: string };
type Sent = Extract<Result, { ok: true }>;

const WAIT_SECS = 25;
const VAULTS = [
  { name: 'canary-01', lane: 'canary', deposit: 1000n },
  { name: 'prod-alpha', lane: 'stable', deposit: 2500n },
  { name: 'prod-beta', lane: 'stable', deposit: 5000n },
  { name: 'prod-gamma', lane: 'stable', deposit: 10000n },
] as const;

/** contracts/beaconsafe/src/types.rs */
const CONTROLLER_ERRORS: Record<number, string> = {
  2: 'Paused',
  3: 'PqLockActive',
  5: 'InvalidProposalStatus',
  6: 'ActiveProposalExists',
  7: 'TimelockActive',
  9: 'SameWasmHash',
  11: 'InvalidNonce',
  12: 'NoRollbackTarget',
  14: 'NotActiveProposal',
  15: 'Unauthorized',
};
const VAULT_ERRORS: Record<number, string> = { 1: 'InvalidAmount', 2: 'InsufficientBalance', 3: 'FeeInvariantViolation' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bytes = (data: Uint8Array) => xdr.ScVal.scvBytes(data);
const address = (id: string) => new Address(id).toScVal();
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: 'u64' });

/** Ask again when the network drops a request. Every request here is safe to repeat. */
async function again<T>(ask: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await ask();
    } catch (err) {
      if (i === 3) throw err;
      await sleep(1500);
    }
  }
}

// The RPC can answer from a server that is a ledger behind, so remember which numbers are used up.
const lastSequence = new Map<string, bigint>();

async function submit(
  manifest: Manifest,
  signer: Keypair,
  op: xdr.Operation,
  label: string,
  errors: Record<number, string> = {},
): Promise<Result> {
  const server = new rpc.Server(manifest.rpcUrl);
  const from = signer.publicKey();
  const fetched = BigInt((await again(() => server.getAccount(from))).sequenceNumber());
  const used = lastSequence.get(from) ?? 0n;
  const tx = new TransactionBuilder(new Account(from, String(fetched > used ? fetched : used)), {
    fee: '100000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();

  const sim = await again(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) {
    const code = Number(/Error\(Contract, #(\d+)\)/.exec(sim.error)?.[1]);
    if (!errors[code]) throw new Error(`${label}: ${sim.error.slice(0, 200)}`);
    return { ok: false, reason: errors[code] };
  }

  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(signer);
  let sent = await again(() => server.sendTransaction(ready));
  for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 5; i++) {
    await sleep(3000);
    sent = await again(() => server.sendTransaction(ready));
  }
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    throw new Error(`Testnet did not accept "${label}" (${sent.errorResult?.result.type ?? sent.status})`);
  }
  for (let i = 0; i < 90; i++) {
    const done = await again(() => server.getTransaction(sent.hash));
    if (done.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      lastSequence.set(from, BigInt(ready.sequence));
      const record: TxRecord = {
        label,
        hash: sent.hash,
        ledger: done.ledger,
        url: `${manifest.explorerBase}/tx/${sent.hash}`,
        timestamp: new Date().toISOString(),
      };
      manifest.txHistory.unshift(record);
      return { ok: true, tx: record, value: done.returnValue ? scValToNative(done.returnValue) : null };
    }
    if (done.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`"${label}" failed: ${sent.hash}`);
    await sleep(1000);
  }
  throw new Error(`Testnet took too long to confirm "${label}"`);
}

function must(result: Result): Sent {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result;
}

async function fund(manifest: Manifest, publicKey: string): Promise<void> {
  const server = new rpc.Server(manifest.rpcUrl);
  await again(async () => {
    const resp = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
    if (!resp.ok && !(await resp.text()).includes('createAccountAlreadyExist')) {
      throw new Error(`Friendbot, which hands out test money, answered ${resp.status}`);
    }
  });
  for (let i = 0; i < 15; i++) {
    if (await server.getAccount(publicKey).then(() => true, () => false)) return;
    await sleep(1000);
  }
}

/** Upload contract code only if Testnet doesn't have it (it is wiped now and then). */
async function ensureCode(manifest: Manifest, signer: Keypair, hash: string, url: string): Promise<void> {
  const server = new rpc.Server(manifest.rpcUrl);
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: hexToBytes(hash) }));
  const { entries, latestLedger } = await again(() => server.getLedgerEntries(key));
  if ((entries[0]?.liveUntilLedgerSeq ?? 0) > latestLedger + 1000) return;
  const wasm = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const { value } = must(await submit(manifest, signer, Operation.uploadContractWasm({ wasm }), 'upload contract code'));
  if (bytesHex(value) !== hash) throw new Error('This page was built with different contract code than it expects');
}

/** One controller and four vaults with a deposit in each, on Testnet. */
export async function openFleet(base: Manifest, onProgress: (step: number, text: string) => void): Promise<OwnFleet> {
  const [admin, user, relayer] = [Keypair.random(), Keypair.random(), Keypair.random()];
  const guardian = generateGuardianKeypair();
  const manifest: Manifest = {
    ...base,
    minDelaySecs: WAIT_SECS,
    adminPublicKey: admin.publicKey(),
    userPublicKey: user.publicKey(),
    pqGuardianPublicKeyHex: guardian.publicKeyHex,
    vaults: [],
    txHistory: [],
  };

  onProgress(0, 'Getting test money');
  await Promise.all([admin, user, relayer].map((key) => fund(manifest, key.publicKey())));

  onProgress(1, 'Putting the controller on Testnet');
  const { wasmHashes } = manifest;
  await ensureCode(manifest, admin, wasmHashes.beaconsafe, beaconsafeWasm);
  await ensureCode(manifest, admin, wasmHashes.vaultV1, vaultV1Wasm);
  await ensureCode(manifest, admin, wasmHashes.vaultV2Healthy, vaultV2HealthyWasm);
  await ensureCode(manifest, admin, wasmHashes.vaultV2Buggy, vaultV2BuggyWasm);
  const controller = must(
    await submit(
      manifest,
      admin,
      Operation.createCustomContract({
        address: new Address(admin.publicKey()),
        wasmHash: hexToBytes(wasmHashes.beaconsafe),
        salt: crypto.getRandomValues(new Uint8Array(32)),
        constructorArgs: [
          address(admin.publicKey()),
          u64(WAIT_SECS),
          bytes(hexToBytes(wasmHashes.vaultV1)),
          bytes(hexToBytes(guardian.publicKeyHex)),
        ],
      }),
      'deploy:beaconsafe',
    ),
  );
  manifest.beaconsafeId = String(controller.value);

  // Each deposit goes out while the next vault is being made: two accounts, one ledger.
  let deposits: Promise<unknown> = Promise.resolve();
  for (const [i, { name, lane, deposit }] of VAULTS.entries()) {
    onProgress(2 + i, `Opening ${name}`);
    const made = must(
      await submit(
        manifest,
        admin,
        new Contract(manifest.beaconsafeId).call(
          'deploy_vault',
          address(admin.publicKey()),
          xdr.ScVal.scvU32(lane === 'canary' ? 0 : 1),
          bytes(crypto.getRandomValues(new Uint8Array(32))),
          nativeToScVal(name, { type: 'string' }),
          address(admin.publicKey()),
        ),
        `deploy_vault:${name}`,
      ),
    );
    const vault = String(made.value);
    manifest.vaults.push({ name, lane, address: vault, initialDeposit: String(deposit) });
    const args = [address(user.publicKey()), nativeToScVal(deposit, { type: 'i128' })];
    deposits = deposits.then(async () =>
      must(await submit(manifest, user, new Contract(vault).call('deposit', ...args), `deposit:${name}`)),
    );
    deposits.catch(() => {}); // reported by the await below
  }
  onProgress(2 + VAULTS.length, 'Putting money in the vaults');
  await deposits;

  return {
    manifest,
    keys: { admin: admin.secret(), user: user.secret(), relayer: relayer.secret(), guardian: guardian.secretKeyHex },
  };
}
export const OPEN_STEPS = 3 + VAULTS.length;

const asAdmin = ({ manifest, keys }: OwnFleet, method: string, args: xdr.ScVal[], label = method) => {
  const admin = Keypair.fromSecret(keys.admin);
  const op = new Contract(manifest.beaconsafeId).call(method, address(admin.publicKey()), ...args);
  return submit(manifest, admin, op, label, CONTROLLER_ERRORS);
};
/** Sent by an account with no rights of its own: only the guardian's signature counts. */
const relay = ({ manifest, keys }: OwnFleet, method: string, args: xdr.ScVal[]) =>
  submit(
    manifest,
    Keypair.fromSecret(keys.relayer),
    new Contract(manifest.beaconsafeId).call(method, ...args),
    method,
    CONTROLLER_ERRORS,
  );
const controllerRead = <T>({ manifest }: OwnFleet, method: string, args: xdr.ScVal[] = []) =>
  again(() => simRead<T>(new rpc.Server(manifest.rpcUrl), manifest.beaconsafeId, method, args, manifest.adminPublicKey));
const getState = (fleet: OwnFleet) => controllerRead<Record<string, unknown>>(fleet, 'get_state');

function activeProposal(state: Record<string, unknown>): bigint {
  const id = BigInt(String(state.active_proposal_id ?? 0));
  if (id === 0n) throw new Error('There is no release in the test lane');
  return id;
}

export function release(fleet: OwnFleet, variant: 'buggy' | 'healthy'): Promise<Result> {
  const { vaultV2Buggy, vaultV2Healthy } = fleet.manifest.wasmHashes;
  const [hash, label] =
    variant === 'buggy' ? [vaultV2Buggy, 'v2-buggy (95% fee regression)'] : [vaultV2Healthy, 'v2-healthy (0.15% fee upgrade)'];
  const args = [bytes(hexToBytes(hash)), nativeToScVal(label, { type: 'string' })];
  return asAdmin(fleet, 'propose_canary_upgrade', args, `propose_canary:${variant}`);
}

export async function veto(fleet: OwnFleet): Promise<Result> {
  const state = await getState(fleet);
  const id = activeProposal(state);
  const proposal = await controllerRead<Record<string, unknown>>(fleet, 'get_proposal', [u64(id)]);
  const nonce = BigInt(String(state.pq_nonce ?? 0));
  const back = bytesHex(proposal.prev_stable_wasm);
  const signature = signVeto(fleet.keys.guardian, fleet.manifest.beaconsafeId, id, nonce, back);
  return relay(fleet, 'veto_canary_pq', [u64(id), u64(nonce), bytes(signature)]);
}

export async function guardianUnpause(fleet: OwnFleet): Promise<Result> {
  const state = await getState(fleet);
  const nonce = BigInt(String(state.pq_nonce ?? 0));
  const signature = signUnpause(fleet.keys.guardian, fleet.manifest.beaconsafeId, nonce, bytesHex(state.stable_wasm));
  return relay(fleet, 'unpause_pq', [u64(nonce), bytes(signature)]);
}

export const promote = async (fleet: OwnFleet) =>
  asAdmin(fleet, 'promote_to_stable', [u64(activeProposal(await getState(fleet)))]);
export const rollBack = (fleet: OwnFleet) => asAdmin(fleet, 'emergency_rollback_stable', []);
export const adminUnpause = (fleet: OwnFleet) => asAdmin(fleet, 'unpause_admin', []);

export async function withdraw({ manifest, keys }: OwnFleet, name: string, amount: bigint): Promise<Result> {
  const vault = manifest.vaults.find((v) => v.name === name)!;
  const user = Keypair.fromSecret(keys.user);
  const op = new Contract(vault.address).call(
    'withdraw',
    address(user.publicKey()),
    nativeToScVal(amount, { type: 'i128' }),
  );
  const result = await submit(manifest, user, op, `withdraw:${name}`, VAULT_ERRORS);
  // The page marks a balance that isn't what it should be.
  if (result.ok) vault.initialDeposit = String(BigInt(vault.initialDeposit) - amount);
  return result;
}
