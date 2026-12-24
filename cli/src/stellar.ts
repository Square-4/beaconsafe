import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { EXPLORER_BASE, FRIENDBOT_URL, NETWORK_PASSPHRASE, RPC_URL, type TxRecord } from './config.js';
import { bytesToHex } from './pq.js';

export const server = new rpc.Server(RPC_URL, { allowHttp: false });

export function explorerTxUrl(hash: string): string {
  return `${EXPLORER_BASE}/tx/${hash}`;
}

export function explorerContractUrl(id: string): string {
  return `${EXPLORER_BASE}/contract/${id}`;
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

export async function fundWithFriendbot(publicKey: string): Promise<void> {
  try {
    await server.getAccount(publicKey);
    return;
  } catch {
    // Not funded yet.
  }
  const resp = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Friendbot failed for ${publicKey} (${resp.status}): ${body.slice(0, 200)}`);
  }
  // Wait briefly for account to propagate to RPC.
  for (let i = 0; i < 10; i++) {
    try {
      await server.getAccount(publicKey);
      return;
    } catch {
      await sleep(1000);
    }
  }
}

async function pollTx(hash: string): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  for (let i = 0; i < 40; i++) {
    const res = await server.getTransaction(hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return res;
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction ${hash} failed on-chain: ${JSON.stringify(res.resultXdr?.toXDR('base64') ?? 'unknown')}`);
    }
    await sleep(1500);
  }
  throw new Error(`Timed out waiting for transaction ${hash}`);
}

/** The contract itself failed, as opposed to the network not answering. */
export class ContractCallError extends Error {}

export async function sendPreparedTx(
  tx: ReturnType<TransactionBuilder['build']>,
  signer: Keypair,
  label: string,
): Promise<{ result: rpc.Api.GetSuccessfulTransactionResponse; record: TxRecord }> {
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  let sent = await server.sendTransaction(prepared);
  for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 5; i++) {
    await sleep(3000);
    sent = await server.sendTransaction(prepared);
  }
  if (sent.status === 'TRY_AGAIN_LATER') throw new Error(`Testnet is too busy for ${label}, try again`);
  if (sent.status === 'ERROR') {
    throw new Error(`RPC rejected ${label}: ${JSON.stringify(sent.errorResult?.toXDR('base64') ?? sent)}`);
  }
  const result = await pollTx(sent.hash);
  const record: TxRecord = {
    label,
    hash: sent.hash,
    ledger: result.ledger,
    url: explorerTxUrl(sent.hash),
    timestamp: new Date().toISOString(),
  };
  return { result, record };
}

export async function uploadWasm(
  signer: Keypair,
  wasmPath: string,
  label: string,
): Promise<{ wasmHashHex: string; record: TxRecord }> {
  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmHashHex = crypto.createHash('sha256').update(wasmBytes).digest('hex');
  const account = await server.getAccount(signer.publicKey());

  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.uploadContractWasm({ wasm: wasmBytes }))
    .setTimeout(60)
    .build();

  const { record } = await sendPreparedTx(tx, signer, `upload:${label}`);
  return { wasmHashHex, record };
}

export async function deployContractWithConstructor(
  signer: Keypair,
  wasmHashHex: string,
  args: xdr.ScVal[],
  label: string,
  saltHex?: string,
): Promise<{ contractId: string; record: TxRecord }> {
  const account = await server.getAccount(signer.publicKey());
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(32);

  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.createCustomContract({
        address: new Address(signer.publicKey()),
        wasmHash: Buffer.from(wasmHashHex, 'hex'),
        salt,
        constructorArgs: args,
      }),
    )
    .setTimeout(60)
    .build();

  const { result, record } = await sendPreparedTx(tx, signer, `deploy:${label}`);
  const rv = result.returnValue;
  if (!rv) {
    throw new Error(`No returnValue when deploying ${label}`);
  }
  const contractId = String(scValToNative(rv));
  return { contractId, record };
}

export async function invokeWrite(
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  label: string,
): Promise<{ value: unknown; record: TxRecord }> {
  const account = await server.getAccount(signer.publicKey());
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const { result, record } = await sendPreparedTx(tx, signer, label);
  const value = result.returnValue ? scValToNative(result.returnValue) : null;
  return { value, record };
}

export async function simulateRead<T = unknown>(
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  sourcePublicKey?: string,
): Promise<T> {
  const fallbackPub = sourcePublicKey ?? Keypair.random().publicKey();
  // Use a dummy account sequence 0 if no real source account was passed; simulation doesn't need funding.
  let account;
  try {
    account = await server.getAccount(fallbackPub);
  } catch {
    account = new (await import('@stellar/stellar-sdk')).Account(fallbackPub, '0');
  }
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  // Reading twice is harmless, so one lost answer doesn't have to end a demo.
  const sim = await server.simulateTransaction(tx).catch(() => sleep(2000).then(() => server.simulateTransaction(tx)));
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractCallError(`Simulation failed for ${contractId}.${method}: ${sim.error}`);
  }
  if (!sim.result?.retval) {
    return null as T;
  }
  return scValToNative(sim.result.retval) as T;
}

export function normalizeBytesHex(val: unknown): string {
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return bytesToHex(new Uint8Array(val));
  }
  return String(val ?? '');
}
