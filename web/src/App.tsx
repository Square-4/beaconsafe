import { useCallback, useEffect, useState } from 'react';
import { fetchSnapshot, runAction, type FleetSnapshot } from './api';
import { Dashboard } from './Dashboard';
import { TryIt } from './TryIt';

export default function App() {
  const [snap, setSnap] = useState<FleetSnapshot | null>(null);
  /** True when the local server is running and holds the keys of its fleet. */
  const [interactive, setInteractive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ownOpen, setOwnOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [stale, setStale] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetchSnapshot();
      setSnap(res.snapshot);
      setInteractive(res.interactive);
      setStale(null);
    } catch (err) {
      setStale(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(true), 12000);
    return () => clearInterval(poll);
  }, [load]);

  const exec = async (action: string, label: string, body: Record<string, unknown> = {}) => {
    setBusy(action);
    setNotice(null);
    try {
      const next = await runAction(action, body);
      setSnap(next);
      setStale(null);
      setNotice({ kind: 'ok', text: `${label} confirmed at ledger ${next.latestLedger}` });
    } catch (err) {
      setNotice({ kind: 'err', text: `${label} failed: ${err instanceof Error ? err.message : String(err)}` });
      void load(true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page">
      <header className="header">
        <div className="title-group">
          <h1>beaconsafe</h1>
          <span className="subtitle">Safe upgrades for many Stellar contracts at once</span>
        </div>
        <div className="header-right">
          {snap && <span className="tag">testnet p{snap.protocolVersion}</span>}
          {snap && <span className="tag">ledger {snap.latestLedger}</span>}
          {interactive && <span className="tag ok">signer connected</span>}
          <a className="btn" href="https://github.com/Square-4/beaconsafe" target="_blank" rel="noreferrer">
            Code
          </a>
          {!ownOpen && (
            <button className="btn" onClick={() => void load(true)} disabled={Boolean(busy)}>
              Refresh
            </button>
          )}
        </div>
      </header>

      {!interactive && !loading && <TryIt onOpen={setOwnOpen} />}

      {!ownOpen && !snap && loading && <section className="panel empty">Reading our vaults from Testnet...</section>}
      {!ownOpen && !snap && !loading && (
        <div className="status-strip err">
          <span>Could not load our vaults: {stale ?? 'no answer from Testnet'}</span>
          <button className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {!ownOpen && snap && !interactive && <h2 className="section-title">Our published vaults, live from Testnet (view only)</h2>}
      {!ownOpen && snap && (
        <Dashboard
          snap={snap}
          stale={stale}
          hint={interactive ? 'writes broadcast via localhost:4177' : 'view only'}
          controls={
            interactive ? { busy, notice, exec: (action, label, body) => void exec(action, label, body) } : undefined
          }
        />
      )}

      <footer className="footer">
        <span>beaconsafe (MIT). Testnet only, not audited.</span>
        <span>soroban-sdk 30.1.0, CAP-85 / CAP-87</span>
      </footer>
    </div>
  );
}
