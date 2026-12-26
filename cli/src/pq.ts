import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';

// The web page signs with this file too: no Node APIs in here.
const PQ_ACTION_VETO = 1;
const PQ_ACTION_UNPAUSE = 2;
const encoder = new TextEncoder();
export const PQ_CONTEXT = encoder.encode('beaconsafe-pq-guardian-v1');

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid hex length: ${clean.length}`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function u64ToBeBytes(val: bigint | number): Uint8Array {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setBigUint64(0, BigInt(val), false);
  return new Uint8Array(buf);
}

export function generateGuardianKeypair(): { publicKeyHex: string; secretKeyHex: string } {
  const { publicKey, secretKey } = ml_dsa44.keygen();
  if (publicKey.length !== 1312) {
    throw new Error(`Expected ML-DSA-44 public key len 1312, got ${publicKey.length}`);
  }
  return {
    publicKeyHex: bytesToHex(publicKey),
    secretKeyHex: bytesToHex(secretKey),
  };
}

/**
 * Exact byte-for-byte mirror of Rust `BeaconSafe::build_pq_message`:
 * b"BSV1" (4) || action (1) || contract_id_str (56 ASCII) || proposal_id_be (8) || nonce_be (8) || target_wasm (32)
 * Total length: 109 bytes.
 */
export function buildPqMessage(
  action: number,
  contractId: string,
  proposalId: bigint | number,
  nonce: bigint | number,
  targetWasmHex: string,
): Uint8Array {
  const idBytes = encoder.encode(contractId);
  if (idBytes.length !== 56) {
    throw new Error(`Expected 56-char Soroban contract ID, got ${idBytes.length}: ${contractId}`);
  }
  const wasmBytes = hexToBytes(targetWasmHex);
  if (wasmBytes.length !== 32) {
    throw new Error(`Expected 32-byte WASM hash, got ${wasmBytes.length}`);
  }

  const out = new Uint8Array(109);
  out.set(encoder.encode('BSV1'), 0);
  out[4] = action;
  out.set(idBytes, 5);
  out.set(u64ToBeBytes(proposalId), 61);
  out.set(u64ToBeBytes(nonce), 69);
  out.set(wasmBytes, 77);
  return out;
}

export function signVeto(
  secretKeyHex: string,
  contractId: string,
  proposalId: bigint | number,
  nonce: bigint | number,
  revertToWasmHex: string,
): Uint8Array {
  const msg = buildPqMessage(PQ_ACTION_VETO, contractId, proposalId, nonce, revertToWasmHex);
  const sig = ml_dsa44.sign(msg, hexToBytes(secretKeyHex), { context: PQ_CONTEXT });
  if (sig.length !== 2420) {
    throw new Error(`Expected ML-DSA-44 signature len 2420, got ${sig.length}`);
  }
  return sig;
}

export function signUnpause(
  secretKeyHex: string,
  contractId: string,
  nonce: bigint | number,
  stableWasmHex: string,
): Uint8Array {
  const msg = buildPqMessage(PQ_ACTION_UNPAUSE, contractId, 0n, nonce, stableWasmHex);
  const sig = ml_dsa44.sign(msg, hexToBytes(secretKeyHex), { context: PQ_CONTEXT });
  if (sig.length !== 2420) {
    throw new Error(`Expected ML-DSA-44 signature len 2420, got ${sig.length}`);
  }
  return sig;
}
