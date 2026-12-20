import crypto from 'node:crypto';
import path from 'node:path';
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  EXPLORER_BASE,
  MIN_DELAY_SECS,
  RPC_URL,
  WASM_DIR,
  saveDeployment,
  saveSecrets,
  type DeployedVault,
  type DeploymentManifest,
  type TxRecord,
} from './config.js';
import { generateGuardianKeypair, hexToBytes } from './pq.js';
import {
  deployContractWithConstructor,
  fundWithFriendbot,
  invokeWrite,
  server,
  uploadWasm,
} from './stellar.js';

function laneScVal(lane: 'canary' | 'stable'): xdr.ScVal {
  // Soroban integer enum `Lane { Canary = 0, Stable = 1 }` encodes as u32.
  return xdr.ScVal.scvU32(lane === 'canary' ? 0 : 1);
}

async function main() {
  console.log('[deploy] Checking Stellar Testnet RPC protocol version...');
  const versionInfo = await server.getVersionInfo();
  console.log(`[deploy] Connected to ${RPC_URL} (protocolVersion=${versionInfo.protocolVersion})`);

  // Generate fresh dedicated Testnet-only identities. Never committed to git!
  const admin = Keypair.random();
  const user = Keypair.random();
  const relayer = Keypair.random();
  const pqGuardian = generateGuardianKeypair();

  saveSecrets({
    adminSecret: admin.secret(),
    userSecret: user.secret(),
    relayerSecret: relayer.secret(),
    pqGuardianSecretKeyHex: pqGuardian.secretKeyHex,
    pqGuardianPublicKeyHex: pqGuardian.publicKeyHex,
  });

  console.log('[deploy] Funding fresh Testnet accounts via Friendbot...');
  await Promise.all([
    fundWithFriendbot(admin.publicKey()),
    fundWithFriendbot(user.publicKey()),
    fundWithFriendbot(relayer.publicKey()),
  ]);

  const txHistory: TxRecord[] = [];

  console.log('[deploy] Uploading 4 compiled Soroban WASMs...');
  const upBeacon = await uploadWasm(admin, path.join(WASM_DIR, 'beaconsafe.wasm'), 'beaconsafe');
  const upV1 = await uploadWasm(admin, path.join(WASM_DIR, 'vault_v1.wasm'), 'vault-v1');
  const upV2Ok = await uploadWasm(admin, path.join(WASM_DIR, 'vault_v2_healthy.wasm'), 'vault-v2-healthy');
  const upV2Bad = await uploadWasm(admin, path.join(WASM_DIR, 'vault_v2_buggy.wasm'), 'vault-v2-buggy');
  txHistory.push(upBeacon.record, upV1.record, upV2Ok.record, upV2Bad.record);

  console.log(`[deploy]   beaconsafe       = ${upBeacon.wasmHashHex}`);
  console.log(`[deploy]   vault-v1         = ${upV1.wasmHashHex}`);
  console.log(`[deploy]   vault-v2-healthy = ${upV2Ok.wasmHashHex}`);
  console.log(`[deploy]   vault-v2-buggy   = ${upV2Bad.wasmHashHex}`);

  console.log('[deploy] Deploying BeaconSafe controller (CAP-85 ExternalRef + CAP-87 ML-DSA-44)...');
  const { contractId: beaconsafeId, record: beaconRec } = await deployContractWithConstructor(
    admin,
    upBeacon.wasmHashHex,
    [
      new Address(admin.publicKey()).toScVal(),
      nativeToScVal(BigInt(MIN_DELAY_SECS), { type: 'u64' }),
      xdr.ScVal.scvBytes(Buffer.from(hexToBytes(upV1.wasmHashHex))),
      xdr.ScVal.scvBytes(Buffer.from(hexToBytes(pqGuardian.publicKeyHex))),
    ],
    'beaconsafe',
  );
  txHistory.push(beaconRec);
  console.log(`[deploy] BeaconSafe deployed: ${beaconsafeId}`);

  // Deploy 1 Canary + 3 Production vaults via CAP-85 ExternalRef through BeaconSafe!
  const specs: Array<{ name: string; lane: 'canary' | 'stable'; deposit: bigint }> = [
    { name: 'canary-01', lane: 'canary', deposit: 1000n },
    { name: 'prod-alpha', lane: 'stable', deposit: 2500n },
    { name: 'prod-beta', lane: 'stable', deposit: 5000n },
    { name: 'prod-gamma', lane: 'stable', deposit: 10000n },
  ];

  const vaults: DeployedVault[] = [];
  for (const spec of specs) {
    console.log(`[deploy] Deploying ${spec.name} (${spec.lane} lane via ExternalRef)...`);
    const salt = crypto.randomBytes(32);
    const { value: addrVal, record: deployRec } = await invokeWrite(
      admin,
      beaconsafeId,
      'deploy_vault',
      [
        new Address(admin.publicKey()).toScVal(),
        laneScVal(spec.lane),
        xdr.ScVal.scvBytes(salt),
        nativeToScVal(spec.name, { type: 'string' }),
        new Address(admin.publicKey()).toScVal(),
      ],
      `deploy_vault:${spec.name}`,
    );
    const vaultAddr = String(addrVal);
    txHistory.push(deployRec);

    const { record: depRec } = await invokeWrite(
      user,
      vaultAddr,
      'deposit',
      [
        new Address(user.publicKey()).toScVal(),
        nativeToScVal(spec.deposit, { type: 'i128' }),
      ],
      `deposit:${spec.name}`,
    );
    txHistory.push(depRec);

    vaults.push({
      name: spec.name,
      lane: spec.lane,
      address: vaultAddr,
      initialDeposit: spec.deposit.toString(),
      deployTxHash: deployRec.hash,
      depositTxHash: depRec.hash,
    });
    console.log(`[deploy]   ${spec.name} = ${vaultAddr} (deposit=${spec.deposit})`);
  }

  const manifest: DeploymentManifest = {
    network: 'testnet',
    protocolVersion: versionInfo.protocolVersion,
    rpcUrl: RPC_URL,
    explorerBase: EXPLORER_BASE,
    deployedAt: new Date().toISOString(),
    minDelaySecs: MIN_DELAY_SECS,
    beaconsafeId,
    beaconsafeDeployTxHash: beaconRec.hash,
    adminPublicKey: admin.publicKey(),
    userPublicKey: user.publicKey(),
    relayerPublicKey: relayer.publicKey(),
    pqGuardianPublicKeyHex: pqGuardian.publicKeyHex,
    pqGuardianAlgo: 'ML-DSA-44 (FIPS 204 / CAP-87)',
    wasmHashes: {
      beaconsafe: upBeacon.wasmHashHex,
      vaultV1: upV1.wasmHashHex,
      vaultV2Healthy: upV2Ok.wasmHashHex,
      vaultV2Buggy: upV2Bad.wasmHashHex,
    },
    vaults,
    txHistory,
  };

  saveDeployment(manifest);
  console.log('\n[deploy] Done! Saved public manifest to deployments/testnet.json (zero secrets).');
}

main().catch((err) => {
  console.error('[deploy] FAILED:', err);
  process.exit(1);
});
