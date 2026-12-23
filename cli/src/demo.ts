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
  unpauseAdmin,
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

  console.log('\n[demo] Step 1: Proposing v2-buggy (95% fee regression) onto the canary lane only...');
  const p1 = await proposeUpgrade('buggy');
  steps.push({ step: 'propose_buggy_canary', proposalId: p1.proposalId, tx: p1.record });
  const afterBuggy = await getFleetSnapshot();
  printFleet('1. Buggy v2 on canary, the stable vaults did not change', afterBuggy);

  if (afterBuggy.smokeCheck.canaryHealthy) {
    throw new Error('Expected canary to fail health check on v2-buggy!');
  }
  if (!afterBuggy.smokeCheck.stableHealthy) {
    throw new Error('Production vaults should remain healthy during canary failure!');
  }

  console.log('\n[demo] Step 2: The guardian vetoes it with an ML-DSA-44 signature (CAP-87)...');
  const vetoTx = await pqVetoCanary(p1.proposalId);
  steps.push({ step: 'pq_veto_and_rollback', proposalId: p1.proposalId, tx: vetoTx });
  const afterVeto = await getFleetSnapshot();
  printFleet('2. After the veto: canary is back on v1, the controller is locked', afterVeto);

  console.log('\n[demo] Step 3: The admin key tries to unlock it...');
  const adminAttempt = await tryAdminUnpauseExpectingReject();
  console.log(`  admin unpause rejected = ${adminAttempt.rejected} (${adminAttempt.message.slice(0, 120)})`);
  steps.push({ step: 'admin_unpause_blocked', ...adminAttempt });
  if (!adminAttempt.message.includes('Error(Contract, #3)')) {
    throw new Error('Expected unpause_admin to be rejected with PqLockActive!');
  }

  console.log('\n[demo] Step 4: The guardian unlocks it with a new signature...');
  const unpauseTx = await pqUnpause();
  steps.push({ step: 'pq_unpause', tx: unpauseTx });

  console.log('\n[demo] Step 5: Proposing v2-healthy (0.15% lower fee) onto the canary lane...');
  const p2 = await proposeUpgrade('healthy');
  steps.push({ step: 'propose_healthy_canary', proposalId: p2.proposalId, tx: p2.record });
  const afterHealthy = await getFleetSnapshot();
  printFleet('3. After Healthy v2 on Canary', afterHealthy);

  const activeProp = afterHealthy.proposals.find((p) => p.id === p2.proposalId);
  if (activeProp) {
    const waitSecs = Math.max(0, activeProp.eta - afterHealthy.latestLedgerCloseTime + 6);
    if (waitSecs > 0) {
      console.log(`\n[demo] Step 6: Promoting too early is rejected. Then waiting ${waitSecs}s for the timelock...`);
      try {
        await promoteToStable(p2.proposalId);
        throw new Error('Early promote should have failed while timelock active!');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.includes('Error(Contract, #7)')) throw e; // TimelockActive
        console.log(`  early promote rejected as expected: ${msg.slice(0, 120)}`);
        steps.push({ step: 'early_promote_rejected', message: msg.slice(0, 200) });
      }
      await sleep(waitSecs * 1000);
    }
  }

  console.log('\n[demo] Step 7: One transaction moves all 3 stable vaults to v2-healthy...');
  const promoteTx = await promoteToStable(p2.proposalId);
  steps.push({ step: 'promote_to_stable', proposalId: p2.proposalId, tx: promoteTx });
  const afterPromote = await getFleetSnapshot();
  printFleet('4. All 4 vaults on v2, balances unchanged', afterPromote);

  // Check balances match initial deposits.
  for (const v of afterPromote.vaults) {
    if (v.userBalance !== v.initialDeposit) {
      throw new Error(`State loss detected on ${v.name}: ${v.userBalance} != ${v.initialDeposit}`);
    }
    if (v.version !== 2 || v.feeBps !== 15 || !v.healthy) {
      throw new Error(`Unexpected state on ${v.name}: v${v.version} fee=${v.feeBps} healthy=${v.healthy}`);
    }
  }

  console.log('\n[demo] Step 8: Say v2 turns out bad after all. One transaction puts every vault back on v1...');
  const rollbackTx = await emergencyRollbackStable();
  steps.push({ step: 'emergency_rollback_stable', tx: rollbackTx });
  const afterRollback = await getFleetSnapshot();
  printFleet('5. All 4 vaults back on v1, balances unchanged', afterRollback);
  for (const v of afterRollback.vaults) {
    if (v.version !== 1 || v.feeBps !== 25 || !v.healthy || v.userBalance !== v.initialDeposit) {
      throw new Error(`Unexpected state on ${v.name} after the rollback: v${v.version} fee=${v.feeBps} bal=${v.userBalance}`);
    }
  }
  if (!afterRollback.controller.paused) throw new Error('A rollback should pause new releases until someone has looked at it!');
  steps.push({ step: 'unpause_admin', tx: await unpauseAdmin() });

  fs.writeFileSync(
    DEMO_LOG_PATH,
    JSON.stringify({ completedAt: new Date().toISOString(), steps }, null, 2) + '\n',
    'utf8',
  );
  console.log(`\n[demo] Every step ended as expected. Transactions are in ${DEMO_LOG_PATH}`);
  console.log('[demo] See your fleet: npm install --prefix web, then npm run demo');
}

main().catch((err) => {
  console.error('[demo] FAILED:', err);
  process.exit(1);
});
