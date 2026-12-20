import {
  adminAbortCanary,
  emergencyRollbackStable,
  getFleetSnapshot,
  pqUnpause,
  pqVetoCanary,
  promoteToStable,
  proposeUpgrade,
  unpauseAdmin,
} from './actions.js';

async function main() {
  const cmd = process.argv[2] ?? 'status';
  const arg = process.argv[3];

  switch (cmd) {
    case 'status':
    case 'smoke': {
      const snap = await getFleetSnapshot();
      console.log(JSON.stringify(snap, null, 2));
      break;
    }
    case 'propose-buggy': {
      const res = await proposeUpgrade('buggy');
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case 'propose-healthy': {
      const res = await proposeUpgrade('healthy');
      console.log(JSON.stringify(res, null, 2));
      break;
    }
    case 'pq-veto': {
      const rec = await pqVetoCanary(arg);
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    case 'pq-unpause': {
      const rec = await pqUnpause();
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    case 'abort-canary': {
      const rec = await adminAbortCanary(arg);
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    case 'promote': {
      const rec = await promoteToStable(arg);
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    case 'rollback-stable': {
      const rec = await emergencyRollbackStable();
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    case 'unpause-admin': {
      const rec = await unpauseAdmin();
      console.log(JSON.stringify(rec, null, 2));
      break;
    }
    default:
      console.error(`Unknown command: ${cmd}`);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('[cli] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
