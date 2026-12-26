import { useCallback, useEffect, useRef, useState } from 'react';
import { readFleet, type FleetSnapshot, type Manifest, type TxRecord } from './api';
import { Dashboard } from './Dashboard';
import {
  OPEN_STEPS,
  adminUnpause,
  guardianUnpause,
  openFleet,
  promote,
  release,
  rollBack,
  veto,
  withdraw,
  type OwnFleet,
  type Result,
} from './own';

interface Line {
  text: string;
  refused?: string;
  tx?: TxRecord;
}
interface Step {
  title: string;
  why: string;
  button: string;
  run: (fleet: OwnFleet) => Promise<Line[]>;
  /** What has to be true on Testnet afterwards, and how to say it. */
  check: (snap: FleetSnapshot) => boolean;
  after: string;
  /** The check only passes once this step's transaction is in. */
  provesItself?: boolean;
}

const done = (r: Result, text: string): Line => {
  if (!r.ok) throw new Error(`the contract refused this: ${r.reason}`);
  return { text, tx: r.tx };
};
const refused = (r: Result, text: string, reason: string): Line => {
  if (r.ok) throw new Error('the contract let this through, and it should not have');
  if (r.reason !== reason) throw new Error(`expected ${reason}, got ${r.reason}`);
  return { text, refused: r.reason };
};
const versions = (snap: FleetSnapshot) => snap.vaults.map((v) => (v.healthy ? `v${v.version}` : 'bad')).join(' ');
const moneyIsThere = (snap: FleetSnapshot) => snap.vaults.every((v) => v.userBalance === v.initialDeposit);

const STEPS: Step[] = [
  {
    title: 'Release a bad update',
    why: 'This one takes a 95% fee, and nobody can withdraw any more. It goes to the test vault first.',
    button: 'Release it',
    run: async (f) => [done(await release(f, 'buggy'), 'The bad update is out')],
    check: (s) => versions(s) === 'bad v1 v1 v1',
    after: 'Only canary-01 runs it. The other three vaults did not change.',
    provesItself: true,
  },
  {
    title: 'Be a customer',
    why: 'Take 100 out of the broken test vault, and 100 out of a vault that did not get the update.',
    button: 'Withdraw from both',
    run: async (f) => [
      refused(await withdraw(f, 'canary-01', 100n), 'Withdraw from canary-01', 'FeeInvariantViolation'),
      done(await withdraw(f, 'prod-alpha', 100n), 'Withdraw from prod-alpha'),
    ],
    check: (s) => moneyIsThere(s),
    after: 'With a normal shared upgrade, every customer would be stuck like the first one.',
  },
  {
    title: 'Stop it',
    why: 'A second key, kept offline, can stop any release. It signs with ML-DSA-44, made to hold up against quantum computers, and the contract checks the signature.',
    button: 'Sign the veto',
    run: async (f) => [done(await veto(f), 'The guardian key vetoed the release')],
    check: (s) => versions(s) === 'v1 v1 v1 v1' && s.controller.pqLocked,
    after: 'canary-01 is back on v1, and new releases are locked.',
    provesItself: true,
  },
  {
    title: 'Say someone stole the admin key',
    why: 'With it, they try to lift the lock and push the bad update again.',
    button: 'Unlock with the admin key',
    run: async (f) => [refused(await adminUnpause(f), 'Unlock with the admin key', 'PqLockActive')],
    check: (s) => s.controller.pqLocked,
    after: 'Still locked. Only the guardian key can lift its own lock.',
  },
  {
    title: 'Unlock it properly',
    why: 'The guardian key signs again. An old signature would not work: each one counts once.',
    button: 'Unlock with the guardian key',
    run: async (f) => [done(await guardianUnpause(f), 'The guardian key lifted the lock')],
    check: (s) => !s.controller.paused && !s.controller.pqLocked,
    after: 'New releases are possible again.',
    provesItself: true,
  },
  {
    title: 'Release a good update, and try to skip the wait',
    why: 'This one lowers the fee to 0.15%. After the test vault has it, there is a wait of 25 seconds. A real team would set a day or more.',
    button: 'Release it, then skip the wait',
    run: async (f) => {
      const sent = await release(f, 'healthy');
      // Pressed again after a lost answer: it is already there, and the wait may be over by now.
      if (!sent.ok && sent.reason === 'ActiveProposalExists') return [{ text: 'The good update is on the test vault' }];
      return [
        done(sent, 'The good update is on the test vault'),
        refused(await promote(f), 'Give it to everyone right away', 'TimelockActive'),
      ];
    },
    check: (s) => versions(s) === 'v2 v1 v1 v1',
    after: 'The contract enforces the wait, so the admin cannot skip it either.',
  },
  {
    title: 'Give it to everyone',
    why: 'The test vault looks fine, and the wait is over.',
    button: 'Update the other three',
    run: async (f) => [done(await patientPromote(f), 'One transaction updated three vaults')],
    check: (s) => versions(s) === 'v2 v2 v2 v2' && moneyIsThere(s),
    after: 'All four are on v2, and every balance is the same.',
    provesItself: true,
  },
  {
    title: 'Undo it',
    why: 'Say v2 turns out bad after all, days later.',
    button: 'Put everyone back',
    run: async (f) => [done(await rollBack(f), 'One transaction put every vault back')],
    check: (s) => versions(s) === 'v1 v1 v1 v1' && moneyIsThere(s),
    after: 'All four are back on v1, and the money is still there.',
    provesItself: true,
  },
];

/** The countdown runs on this computer's clock, the contract goes by the ledger's. */
async function patientPromote(fleet: OwnFleet): Promise<Result> {
  for (let i = 0; ; i++) {
    const result = await promote(fleet);
    if (result.ok || result.reason !== 'TimelockActive' || i === 8) return result;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** The same buttons the local app has, signed in this tab. */
const FREE_PLAY: Record<string, (fleet: OwnFleet) => Promise<Result>> = {
  'propose-buggy': (f) => release(f, 'buggy'),
  'propose-healthy': (f) => release(f, 'healthy'),
  'pq-veto': veto,
  'pq-unpause': guardianUnpause,
  'unpause-admin': adminUnpause,
  promote,
  'rollback-stable': rollBack,
};

interface Saved {
  fleet: OwnFleet;
  results: Line[][];
}
const KEY = 'beaconsafe-own-fleet';
function restore(): Saved | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Saved | null;
  } catch {
    return null;
  }
}
function save(saved: Saved | null) {
  try {
    if (saved) sessionStorage.setItem(KEY, JSON.stringify(saved));
    else sessionStorage.removeItem(KEY);
  } catch {
    // No storage here: the fleet just won't survive a reload.
  }
}
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function TryIt({ onOpen }: { onOpen: (open: boolean) => void }) {
  const [saved, setSaved] = useState<Saved | null>(restore);
  const [snap, setSnap] = useState<FleetSnapshot | null>(null);
  const [opening, setOpening] = useState<{ step: number; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [now, setNow] = useState(Date.now);
  const next = useRef<HTMLButtonElement>(null);

  const fleet = saved?.fleet;
  const results = saved?.results ?? [];
  const step = STEPS[results.length];

  const keep = useCallback((value: Saved | null) => {
    save(value);
    setSaved(value);
  }, []);

  useEffect(() => onOpen(Boolean(fleet)), [fleet, onOpen]);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => {
    if (fleet && !snap) readFleet(fleet.manifest).then(setSnap, (err) => setError(message(err)));
  }, [fleet, snap]);
  // Move on to the next step, and scroll only if its button is out of sight.
  useEffect(() => {
    if (results.length === 0 || busy) return;
    next.current?.focus({ preventScroll: true });
    next.current?.scrollIntoView({ block: 'nearest' });
  }, [results.length, busy]);

  const open = async () => {
    setError(null);
    setOpening({ step: 0, text: 'Starting' });
    try {
      const base = (await (await fetch('./testnet.json')).json()) as Manifest;
      const own = await openFleet(base, (at, text) => setOpening({ step: at, text }));
      setSnap(await readFleet(own.manifest));
      keep({ fleet: own, results: [] });
    } catch (err) {
      setError(`Could not open your vaults: ${message(err)}. Testnet is slow sometimes, try once more.`);
    } finally {
      setOpening(null);
    }
  };

  const runStep = async () => {
    if (!fleet || !step) return;
    setBusy('step');
    setError(null);
    try {
      // After a failure, the transaction may still have gone through.
      const late = Boolean(error) && step.provesItself && step.check(await readFleet(fleet.manifest));
      const lines = late ? [{ text: 'Testnet answered late, but this went through' }] : await step.run(fleet);
      let after = await readFleet(fleet.manifest);
      // Reads can lag a ledger behind the transaction we just saw.
      for (let i = 0; !step.check(after) && i < 4; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        after = await readFleet(fleet.manifest);
      }
      setSnap(after);
      if (!step.check(after)) throw new Error('the vaults are not in the state this step should leave them in');
      keep({ fleet, results: [...results, lines] });
    } catch (err) {
      setError(`This step did not finish: ${message(err)}`);
      readFleet(fleet.manifest).then(setSnap, () => {});
    } finally {
      setBusy(null);
    }
  };

  const exec = async (action: string, label: string) => {
    if (!fleet) return;
    setBusy(action);
    setNotice(null);
    try {
      const result = await FREE_PLAY[action](fleet);
      setNotice(
        result.ok
          ? { kind: 'ok', text: `${label} confirmed at ledger ${result.tx.ledger}` }
          : { kind: 'err', text: `${label} refused by the contract: ${result.reason}` },
      );
      setSnap(await readFleet(fleet.manifest));
      keep({ fleet, results });
    } catch (err) {
      setNotice({ kind: 'err', text: `${label} failed: ${message(err)}` });
    } finally {
      setBusy(null);
    }
  };

  const leave = () => {
    keep(null);
    setSnap(null);
    setError(null);
    setNotice(null);
  };

  if (!fleet) {
    return (
      <section className="intro">
        <h2>Test an upgrade on one vault before it reaches all of them.</h2>
        <p>
          Say you run a vault for each customer, and they all share the same code. One bad update breaks every vault at once.
          Here you get four vaults of your own, release a bad update, and watch it stop at the first one.
        </p>
        <div className="intro-go">
          <button className="btn primary big" onClick={() => void open()} disabled={Boolean(opening)}>
            {opening ? 'Opening your vaults...' : 'Get my own vaults'}
          </button>
          <span className="hint" role="status">
            {opening
              ? `${opening.text} (${opening.step + 1} of ${OPEN_STEPS})`
              : 'No wallet, no install, no real money. Takes under a minute.'}
          </span>
        </div>
        {opening && <progress max={OPEN_STEPS} value={opening.step} />}
        {error && <p className="problem">{error}</p>}
      </section>
    );
  }

  const active = snap?.proposals.find((p) => p.id === snap.controller.activeProposalId);
  const waiting = step?.button === 'Update the other three' && active ? Math.ceil(active.eta - now / 1000) : 0;

  return (
    <>
      <section className="panel tour">
        <div className="panel-head">
          <h2>{step ? `Your vaults: step ${results.length + 1} of ${STEPS.length}` : 'Your vaults: all steps done'}</h2>
          <button className="btn" onClick={leave} disabled={Boolean(busy)}>
            Close them
          </button>
        </div>
        <div className="tour-body">
          <ol>
            {STEPS.slice(0, results.length + 1).map((s, i) => (
              <li key={s.title} className={i === results.length ? 'current' : ''}>
                <h3>{s.title}</h3>
                {i === results.length ? (
                  <>
                    <p>{s.why}</p>
                    <button
                      ref={next}
                      className="btn primary"
                      onClick={() => void runStep()}
                      disabled={Boolean(busy) || waiting > 0}
                    >
                      {busy ? 'Waiting for Testnet...' : waiting > 0 ? `${s.button} (${waiting} s)` : s.button}
                    </button>
                    {error && <p className="problem">{error}</p>}
                  </>
                ) : (
                  <>
                    {results[i].map((line) => (
                      <p key={line.text} className="line">
                        {line.text}
                        {line.refused && (
                          <>
                            : <span className="tag err">refused, {line.refused}</span>
                          </>
                        )}
                        {line.tx && (
                          <>
                            :{' '}
                            <a href={line.tx.url} target="_blank" rel="noreferrer">
                              see the transaction
                            </a>
                          </>
                        )}
                      </p>
                    ))}
                    <p>{s.after}</p>
                  </>
                )}
              </li>
            ))}
          </ol>
          {snap && (
            <ul className="tour-vaults">
              {snap.vaults.map((v) => (
                <li key={v.address} className={v.healthy ? '' : 'bad'}>
                  <b>{v.name}</b>
                  <span>{v.lane === 'canary' ? 'gets updates first' : 'waits'}</span>
                  <span className="mono">
                    v{v.version}, {(v.feeBps / 100).toFixed(2)}% fee
                  </span>
                  <span className="mono">{v.userBalance} inside</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {!step && (
          <p className="tour-end">
            That is all of it: test on one, wait, update the rest, and undo it if you have to. The buttons below now work on your
            vaults too, so you can try to break it. Releases are paused after an undo, so press <b>Unpause</b> first.
          </p>
        )}
      </section>
      {snap ? (
        <Dashboard
          snap={{ ...snap, txHistory: fleet.manifest.txHistory }}
          controls={step ? undefined : { busy, notice, exec: (action, label) => void exec(action, label) }}
          hint="your own, on Testnet. The keys are only in this tab"
        />
      ) : (
        <section className="panel empty">Reading your vaults from Testnet...</section>
      )}
    </>
  );
}
