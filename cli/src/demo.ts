import fs from 'node:fs';
import { DEMO_LOG_PATH } from './config.js';
import {
  emergencyRollbackStable,
  getFleetSnapshot,
  pqUnpause,
  pqVetoCanary,
  promoteToStable,
  proposeUpgrade,
  tryAdminUnpauseExpectingReject,
} from './actions.js';
import { sleep } from './stellar.js';

function printFleet(title: string, snap: Awaited<ReturnType<typeof getFleetSnapshot>>) {
  console.log(`\n=== ${title} (ledger ${snap.latestLedger}) ===`);
  console.log(`  canary tag: ${snap.controller.canaryTagLabel}`);
  console.log(`  stable tag: ${snap.controller.stableTagLabel}`);
  console.log(`  paused=${snap.controller.paused}  pq_locked=${snap.controller.pqLocked}  pq_nonce=${snap.controller.pqNonce}`);
  for (const v of snap.vaults) {
    console.log(
      `  [${v.lane.padEnd(6)}] ${v.name.padEnd(11)} v${v.version}  fee=${(v.feeBps / 100).toFixed(2)}%  healthy=${String(v.healthy).padEnd(5)}  bal=${v.userBalance}`,
    );
  }
  console.log(`  smoke: ${snap.smokeCheck.summary}`);
}

async function main() {
  const steps: Array<Record<string, unknown>> = [];

  const initial = await getFleetSnapshot();
  printFleet('0. Baseline (All v1)', initial);

  // If previously left paused or non-baseline, inform clearly.
  if (initial.controller.paused || initial.controller.activeProposalId !== '0') {
    console.log('[demo] Note: run against a freshly deployed Testnet fleet for clean step numbering.');
  }

  console.log('\n[demo] Step 1: Proposing v2-buggy (95% fee regression) onto CANARY lane ONLY...');
  const p1 = await proposeUpgrade('buggy');
  steps.push({ step: 'propose_buggy_canary', proposalId: p1.proposalId, tx: p1.record });
  const afterBuggy = await getFleetSnapshot();
  printFleet('1. After Buggy v2 on Canary (Prod Isolated!)', afterBuggy);

  if (afterBuggy.smokeCheck.canaryHealthy) {
    throw new Error('Expected canary to fail health check on v2-buggy!');
  }
  if (!afterBuggy.smokeCheck.stableHealthy) {
    throw new Error('Production vaults should remain healthy during canary failure!');
  }

  console.log('\n[demo] Step 2: Relaying FIPS 204 ML-DSA-44 Post-Quantum Guardian Veto (CAP-87)...');
  const vetoTx = await pqVetoCanary(p1.proposalId);
  steps.push({ step: 'pq_veto_and_rollback', proposalId: p1.proposalId, tx: vetoTx });
  const afterVeto = await getFleetSnapshot();
  printFleet('2. After PQ Guardian Veto (Canary Healed + PQ Locked!)', afterVeto);

  console.log('\n[demo] Step 3: Proving compromised Ed25519 admin CANNOT override PQ lock...');
  const adminAttempt = await tryAdminUnpauseExpectingReject();
  console.log(`  admin unpause rejected = ${adminAttempt.rejected} (${adminAttempt.message.slice(0, 120)})`);
  steps.push({ step: 'admin_unpause_blocked', ...adminAttempt });
  if (!adminAttempt.rejected) {
    throw new Error('Expected unpause_admin to be rejected while pq_locked == true!');
  }

  console.log('\n[demo] Step 4: Post-quantum guardian unpauses with fresh ML-DSA-44 nonce...');
  const unpauseTx = await pqUnpause();
  steps.push({ step: 'pq_unpause', tx: unpauseTx });

  console.log('\n[demo] Step 5: Proposing v2-healthy (0.15% lower fee) onto CANARY lane...');
  const p2 = await proposeUpgrade('healthy');
  steps.push({ step: 'propose_healthy_canary', proposalId: p2.proposalId, tx: p2.record });
  const afterHealthy = await getFleetSnapshot();
  printFleet('3. After Healthy v2 on Canary', afterHealthy);

  const activeProp = afterHealthy.proposals.find((p) => p.id === p2.proposalId);
  if (activeProp) {
    const waitSecs = Math.max(0, activeProp.eta - afterHealthy.latestLedgerCloseTime + 6);
    if (waitSecs > 0) {
      console.log(`\n[demo] Step 6: Verifying on-chain timelock rejects early promote, then waiting ${waitSecs}s...`);
      try {
        await promoteToStable(p2.proposalId);
        throw new Error('Early promote should have failed while timelock active!');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('should have failed')) throw e;
        console.log(`  early promote rejected as expected: ${msg.slice(0, 120)}`);
        steps.push({ step: 'early_promote_rejected', message: msg.slice(0, 200) });
      }
      await sleep(waitSecs * 1000);
    }
  }

  console.log('\n[demo] Step 7: Atomic 1-tx promotion of ALL 3 production vaults to v2-healthy...');
  const promoteTx = await promoteToStable(p2.proposalId);
  steps.push({ step: 'promote_to_stable', proposalId: p2.proposalId, tx: promoteTx });
  const afterPromote = await getFleetSnapshot();
  printFleet('4. After Atomic Fleet Promotion (ALL 4 Vaults v2, Balances Intact!)', afterPromote);

  // Verify every balance matches initial deposit identically!
  for (const v of afterPromote.vaults) {
    if (v.userBalance !== v.initialDeposit) {
      throw new Error(`State loss detected on ${v.name}: ${v.userBalance} != ${v.initialDeposit}`);
    }
    if (v.version !== 2 || v.feeBps !== 15 || !v.healthy) {
      throw new Error(`Unexpected state on ${v.name}: v${v.version} fee=${v.feeBps} healthy=${v.healthy}`);
    }
  }

  fs.writeFileSync(
    DEMO_LOG_PATH,
    JSON.stringify({ completedAt: new Date().toISOString(), steps }, null, 2) + '\n',
    'utf8',
  );
  console.log(`\n[demo] SUCCESS! Full on-chain proof written to ${DEMO_LOG_PATH}`);
  console.log('[demo] (Optional emergencyRollbackStable left uncalled so live fleet showcases healthy v2.)');
  void emergencyRollbackStable;
}

main().catch((err) => {
  console.error('[demo] FAILED:', err);
  process.exit(1);
});
