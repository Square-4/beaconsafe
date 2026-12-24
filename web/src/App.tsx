import { useCallback, useEffect, useState } from 'react';
import { fetchSnapshot, runAction, type FleetSnapshot } from './api';

function short(s: string, head = 6, tail = 5): string {
  if (!s || s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}..${s.slice(-tail)}`;
}

export default function App() {
  const [snap, setSnap] = useState<FleetSnapshot | null>(null);
  const [interactive, setInteractive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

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
    const tick = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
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

  if (loading && !snap) {
    return (
      <div className="page">
        <div className="panel" style={{ padding: 28, color: 'var(--muted)' }}>
          Loading contract state from soroban-testnet.stellar.org...
        </div>
      </div>
    );
  }

  if (!snap) {
    return (
      <div className="page">
        <div className="status-strip err">
          <span>Could not load the fleet: {stale ?? 'no answer from Testnet'}</span>
          <button className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const activeProp = snap.proposals.find((p) => p.id === snap.controller.activeProposalId);
  const etaRemaining = activeProp ? Math.max(0, activeProp.eta - nowSec) : 0;
  const onBuggyStable = snap.controller.stableWasm.toLowerCase() === snap.wasmHashes.vaultV2Buggy.toLowerCase();
  const onHealthyStable = snap.controller.stableWasm.toLowerCase() === snap.wasmHashes.vaultV2Healthy.toLowerCase();
  const hasRollbackTarget =
    snap.controller.stablePrevWasm.toLowerCase() !== snap.controller.stableWasm.toLowerCase();

  const statusTone =
    !snap.smokeCheck.stableHealthy || !snap.smokeCheck.canaryHealthy
      ? 'err'
      : snap.controller.pqLocked || snap.controller.paused
        ? 'warn'
        : 'ok';

  return (
    <div className="page">
      <header className="header">
        <div className="title-group">
          <h1>beaconsafe</h1>
          <span className="subtitle">CAP-85 canary rollout controller with ML-DSA-44 veto</span>
        </div>
        <div className="header-right">
          <span className="tag">testnet p{snap.protocolVersion}</span>
          <span className="tag">ledger {snap.latestLedger}</span>
          <span className={`tag ${interactive ? 'ok' : ''}`}>
            {interactive ? 'signer connected' : 'read-only'}
          </span>
          <button className="btn" onClick={() => void load(true)} disabled={Boolean(busy)}>
            Refresh
          </button>
        </div>
      </header>

      <div className={`status-strip ${statusTone}`}>
        <span>
          {!snap.smokeCheck.canaryHealthy && snap.smokeCheck.stableHealthy
            ? `canary ${snap.vaults.some((v) => v.error) ? 'does not work any more' : 'failed health check (fee_bps > 500)'}; stable lane isolated`
            : !snap.smokeCheck.stableHealthy
              ? 'stable lane failed health check; rollback recommended'
              : snap.controller.pqLocked
                ? 'controller paused under ML-DSA-44 lock; Ed25519 admin cannot unpause'
                : snap.controller.paused
                  ? 'new releases are paused'
                  : 'all lanes healthy'}
        </span>
        <div className="status-flags">
          {snap.controller.pqLocked && <span className="tag err">pq_locked</span>}
          {snap.controller.paused && !snap.controller.pqLocked && <span className="tag warn">paused</span>}
          {stale && (
            <span className="tag warn" title={stale}>
              can't refresh, showing ledger {snap.latestLedger}
            </span>
          )}
          {activeProp && (
            <span className="tag info">
              proposal #{activeProp.id} ({etaRemaining > 0 ? `eta ${etaRemaining}s` : 'timelock passed'})
            </span>
          )}
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>Controller</h2>
          <a className="mono" href={snap.beaconsafeExplorerUrl} target="_blank" rel="noreferrer">
            {short(snap.beaconsafeId, 10, 8)}
          </a>
        </div>
        <div className="meta-grid">
          <div className="meta-cell">
            <div className="meta-label">canary ref</div>
            <div className="meta-value" style={{ color: snap.smokeCheck.canaryHealthy ? 'var(--ok)' : 'var(--err)' }}>
              {snap.controller.canaryTagLabel}
            </div>
            <div className="meta-sub">{short(snap.controller.canaryWasm, 10, 8)}</div>
          </div>
          <div className="meta-cell">
            <div className="meta-label">stable ref</div>
            <div className="meta-value" style={{ color: snap.smokeCheck.stableHealthy ? 'var(--ok)' : 'var(--err)' }}>
              {snap.controller.stableTagLabel}
            </div>
            <div className="meta-sub">{short(snap.controller.stableWasm, 10, 8)}</div>
          </div>
          <div className="meta-cell">
            <div className="meta-label">rollback target</div>
            <div className="meta-value">{short(snap.controller.stablePrevWasm, 10, 8)}</div>
            <div className="meta-sub">timelock {snap.minDelaySecs}s</div>
          </div>
          <div className="meta-cell">
            <div className="meta-label">pq guardian (ML-DSA-44)</div>
            <div className="meta-value">{snap.pqGuardianPublicKeyPreview.replace(' (1,312 B)', '')}</div>
            <div className="meta-sub">nonce {snap.controller.pqNonce}</div>
          </div>
        </div>

        <div className="toolbar" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <div className="btn-group">
            <button
              className="btn danger"
              disabled={!interactive || Boolean(busy) || snap.controller.paused || Boolean(activeProp) || onBuggyStable}
              onClick={() => void exec('propose-buggy', 'stage v2-buggy')}
            >
              {busy === 'propose-buggy' ? 'Staging...' : 'Stage v2-buggy'}
            </button>
            <button
              className="btn"
              disabled={!interactive || Boolean(busy) || snap.controller.paused || Boolean(activeProp) || onHealthyStable}
              onClick={() => void exec('propose-healthy', 'stage v2-healthy')}
            >
              {busy === 'propose-healthy' ? 'Staging...' : 'Stage v2-healthy'}
            </button>
            <span className="divider-v" />
            <button
              className="btn warn"
              disabled={!interactive || Boolean(busy) || !activeProp}
              onClick={() => void exec('pq-veto', 'ML-DSA-44 veto', { proposalId: activeProp?.id })}
            >
              {busy === 'pq-veto' ? 'Signing...' : 'PQ veto'}
            </button>
            <button
              className="btn"
              disabled={!interactive || Boolean(busy) || !snap.controller.paused}
              onClick={() =>
                void exec(
                  snap.controller.pqLocked ? 'pq-unpause' : 'unpause-admin',
                  snap.controller.pqLocked ? 'PQ unpause' : 'admin unpause',
                )
              }
            >
              {busy === 'pq-unpause' || busy === 'unpause-admin'
                ? 'Unpausing...'
                : snap.controller.pqLocked
                  ? 'PQ unpause'
                  : 'Unpause'}
            </button>
          </div>
          <div className="btn-group">
            <button
              className="btn primary"
              disabled={!interactive || Boolean(busy) || !activeProp || snap.controller.paused}
              onClick={() => void exec('promote', `promote #${activeProp?.id}`, { proposalId: activeProp?.id })}
            >
              {busy === 'promote'
                ? 'Promoting...'
                : activeProp && etaRemaining > 0
                  ? `Promote (${etaRemaining}s)`
                  : 'Promote stable'}
            </button>
            <button
              className="btn"
              disabled={!interactive || Boolean(busy) || !hasRollbackTarget}
              onClick={() => void exec('rollback-stable', 'rollback stable')}
            >
              {busy === 'rollback-stable' ? 'Rolling back...' : 'Rollback stable'}
            </button>
          </div>
        </div>

        {notice && <div className={`notice ${notice.kind}`}>{notice.text}</div>}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Fleet ({snap.vaults.length} ExternalRef contracts)</h2>
          <span className="hint">
            {interactive ? 'writes broadcast via localhost:4177' : 'start cli server to enable write actions'}
          </span>
        </div>
        <table>
          <thead>
            <tr>
              <th>Vault</th>
              <th>Lane</th>
              <th>Contract</th>
              <th className="num">Version</th>
              <th className="num">Fee</th>
              <th className="num">Balance</th>
              <th>Health</th>
            </tr>
          </thead>
          <tbody>
            {snap.vaults.map((v) => {
              const balOk = v.userBalance === v.initialDeposit;
              return (
                <tr key={v.address} className={v.healthy ? '' : 'row-err'}>
                  <td style={{ fontWeight: 600 }}>{v.name}</td>
                  <td>
                    <span className={`tag ${v.lane === 'canary' ? 'warn' : ''}`}>{v.lane}</span>
                  </td>
                  <td className="mono">
                    <a href={v.explorerUrl} target="_blank" rel="noreferrer">
                      {short(v.address, 8, 6)}
                    </a>
                  </td>
                  <td className="num mono">{v.error ? '?' : `v${v.version}`}</td>
                  <td
                    className="num mono"
                    style={{ color: v.feeBps > 500 ? 'var(--err)' : 'var(--ink)', fontWeight: v.feeBps > 500 ? 600 : 400 }}
                  >
                    {v.error ? '?' : `${(v.feeBps / 100).toFixed(2)}%`}
                  </td>
                  <td className="num mono" style={{ color: balOk ? 'var(--ink)' : 'var(--err)' }}>
                    {v.error ? '?' : v.userBalance}
                  </td>
                  <td>
                    <span className={`tag ${v.healthy ? 'ok' : 'err'}`}>
                      {v.healthy ? 'healthy' : 'failed'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <div className="two-col">
        <section className="panel">
          <div className="panel-head">
            <h2>Proposals</h2>
          </div>
          {snap.proposals.length === 0 ? (
            <div className="empty">No proposals recorded.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Label</th>
                  <th>WASM</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {snap.proposals.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">#{p.id}</td>
                    <td>{p.label}</td>
                    <td className="mono" style={{ color: 'var(--subtle)' }}>
                      {short(p.newWasm, 6, 4)}
                    </td>
                    <td>
                      <span
                        className={`tag ${
                          p.status === 'Promoted'
                            ? 'ok'
                            : p.status === 'VetoedByPq'
                              ? 'err'
                              : p.status === 'CanaryActive'
                                ? 'info'
                                : 'warn'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Recent Transactions</h2>
          </div>
          {snap.txHistory.length === 0 ? (
            <div className="empty">No transactions recorded.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Action</th>
                  <th className="num">Ledger</th>
                  <th>Hash</th>
                </tr>
              </thead>
              <tbody>
                {snap.txHistory.slice(0, 10).map((tx) => (
                  <tr key={tx.hash}>
                    <td className="mono">{tx.label}</td>
                    <td className="num mono" style={{ color: 'var(--subtle)' }}>
                      {tx.ledger}
                    </td>
                    <td className="mono">
                      <a href={tx.url} target="_blank" rel="noreferrer">
                        {short(tx.hash, 8, 6)}
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <footer className="footer">
        <span>beaconsafe (MIT)</span>
        <span>soroban-sdk 30.1.0, CAP-85 / CAP-87</span>
      </footer>
    </div>
  );
}
