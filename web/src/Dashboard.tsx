import { useEffect, useState } from 'react';
import type { FleetSnapshot } from './api';

export function short(s: string, head = 6, tail = 5): string {
  if (!s || s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}..${s.slice(-tail)}`;
}

export interface Controls {
  busy: string | null;
  notice: { kind: 'ok' | 'err'; text: string } | null;
  exec: (action: string, label: string, body?: Record<string, unknown>) => void;
}

interface Props {
  snap: FleetSnapshot;
  /** Missing when this page can't sign for the fleet. */
  controls?: Controls;
  hint: string;
  stale?: string | null;
}

/** One fleet as it is on Testnet right now. */
export function Dashboard({ snap, controls, hint, stale }: Props) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const tick = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(tick);
  }, []);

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
    <>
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

        {controls && (
          <div className="toolbar" style={{ borderTop: '1px solid var(--border-subtle)' }}>
            <div className="btn-group">
              <button
                className="btn danger"
                disabled={Boolean(controls.busy) || snap.controller.paused || Boolean(activeProp) || onBuggyStable}
                onClick={() => controls.exec('propose-buggy', 'stage v2-buggy')}
              >
                {controls.busy === 'propose-buggy' ? 'Staging...' : 'Stage v2-buggy'}
              </button>
              <button
                className="btn"
                disabled={Boolean(controls.busy) || snap.controller.paused || Boolean(activeProp) || onHealthyStable}
                onClick={() => controls.exec('propose-healthy', 'stage v2-healthy')}
              >
                {controls.busy === 'propose-healthy' ? 'Staging...' : 'Stage v2-healthy'}
              </button>
              <span className="divider-v" />
              <button
                className="btn warn"
                disabled={Boolean(controls.busy) || !activeProp}
                onClick={() => controls.exec('pq-veto', 'ML-DSA-44 veto', { proposalId: activeProp?.id })}
              >
                {controls.busy === 'pq-veto' ? 'Signing...' : 'PQ veto'}
              </button>
              <button
                className="btn"
                disabled={Boolean(controls.busy) || !snap.controller.paused}
                onClick={() =>
                  controls.exec(
                    snap.controller.pqLocked ? 'pq-unpause' : 'unpause-admin',
                    snap.controller.pqLocked ? 'PQ unpause' : 'admin unpause',
                  )
                }
              >
                {controls.busy === 'pq-unpause' || controls.busy === 'unpause-admin'
                  ? 'Unpausing...'
                  : snap.controller.pqLocked
                    ? 'PQ unpause'
                    : 'Unpause'}
              </button>
            </div>
            <div className="btn-group">
              <button
                className="btn primary"
                disabled={Boolean(controls.busy) || !activeProp || snap.controller.paused}
                onClick={() => controls.exec('promote', `promote #${activeProp?.id}`, { proposalId: activeProp?.id })}
              >
                {controls.busy === 'promote'
                  ? 'Promoting...'
                  : activeProp && etaRemaining > 0
                    ? `Promote (${etaRemaining}s)`
                    : 'Promote stable'}
              </button>
              <button
                className="btn"
                disabled={Boolean(controls.busy) || !hasRollbackTarget}
                onClick={() => controls.exec('rollback-stable', 'rollback stable')}
              >
                {controls.busy === 'rollback-stable' ? 'Rolling back...' : 'Rollback stable'}
              </button>
            </div>
          </div>
        )}

        {controls?.notice && <div className={`notice ${controls.notice.kind}`}>{controls.notice.text}</div>}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Fleet ({snap.vaults.length} ExternalRef contracts)</h2>
          <span className="hint">
            {hint}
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

    </>
  );
}
