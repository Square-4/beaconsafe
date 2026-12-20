import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Zap,
} from 'lucide-react';
import { fetchSnapshot, runAction, type FleetSnapshot, type VaultLiveState } from './api';

function short(s: string, head = 6, tail = 5): string {
  if (!s || s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}...${s.slice(-tail)}`;
}

function VaultCard({ vault }: { vault: VaultLiveState }) {
  const feePct = (vault.feeBps / 100).toFixed(2);
  const balMatch = vault.userBalance === vault.initialDeposit;
  return (
    <div className={`vault-card ${vault.lane} ${vault.healthy ? 'healthy' : 'unhealthy'}`}>
      <div className="vault-top">
        <span className="vault-name">{vault.name}</span>
        <span className={`pill ${vault.healthy ? 'ok' : 'err'}`}>
          <span className="dot" />
          {vault.healthy ? 'HEALTHY' : 'INVARIANT FAIL'}
        </span>
      </div>

      <div className="vault-stats">
        <div className="stat">
          <div className="k">Code Version</div>
          <div className="v">v{vault.version}</div>
        </div>
        <div className="stat">
          <div className="k">Withdraw Fee</div>
          <div className={`v ${vault.feeBps > 500 ? 'bad' : 'good'}`}>{feePct}%</div>
        </div>
        <div className="stat">
          <div className="k">User Deposit</div>
          <div className="v">{vault.userBalance}</div>
        </div>
        <div className="stat">
          <div className="k">State Intact</div>
          <div className={`v ${balMatch ? 'good' : 'bad'}`}>{balMatch ? 'YES' : 'DIFF'}</div>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.73rem' }}>
        <span className="mono" style={{ color: 'var(--dim)' }}>
          {short(vault.address, 7, 6)}
        </span>
        <a href={vault.explorerUrl} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          Explorer <ExternalLink size={11} />
        </a>
      </div>
    </div>
  );
}

export default function App() {
  const [snap, setSnap] = useState<FleetSnapshot | null>(null);
  const [interactive, setInteractive] = useState(false);
  const [source, setSource] = useState<'local-api' | 'direct-rpc'>('direct-rpc');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetchSnapshot();
      setSnap(res.snapshot);
      setInteractive(res.interactive);
      setSource(res.source);
    } catch (err) {
      setToast({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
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
    setToast(null);
    try {
      const next = await runAction(action, body);
      setSnap(next);
      setToast({ kind: 'ok', text: `${label} confirmed on Stellar Testnet (ledger ${next.latestLedger}).` });
    } catch (err) {
      setToast({ kind: 'err', text: `${label} rejected: ${err instanceof Error ? err.message : String(err)}` });
      void load(true);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !snap) {
    return (
      <div className="app">
        <div className="card" style={{ marginTop: 40, textAlign: 'center', padding: 48 }}>
          <RefreshCw size={22} className="spin" />
          <p style={{ color: 'var(--muted)' }}>Reading live CAP-85 fleet state from Stellar Testnet RPC...</p>
        </div>
      </div>
    );
  }

  if (!snap) {
    return (
      <div className="app">
        <div className="banner err">
          <div className="banner-left">
            <AlertTriangle size={18} />
            <span>{toast?.text ?? 'Unable to load BeaconSafe deployment manifest.'}</span>
          </div>
          <button className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const canaryVaults = snap.vaults.filter((v) => v.lane === 'canary');
  const stableVaults = snap.vaults.filter((v) => v.lane === 'stable');
  const activeProp = snap.proposals.find((p) => p.id === snap.controller.activeProposalId);
  const etaRemaining = activeProp ? Math.max(0, activeProp.eta - nowSec) : 0;
  const onBuggyStable = snap.controller.stableWasm.toLowerCase() === snap.wasmHashes.vaultV2Buggy.toLowerCase();
  const onHealthyStable = snap.controller.stableWasm.toLowerCase() === snap.wasmHashes.vaultV2Healthy.toLowerCase();
  const hasRollbackTarget =
    snap.controller.stablePrevWasm.toLowerCase() !== snap.controller.stableWasm.toLowerCase();

  const bannerTone = !snap.smokeCheck.stableHealthy || !snap.smokeCheck.canaryHealthy
    ? 'err'
    : snap.controller.pqLocked || snap.controller.paused
      ? 'warn'
      : 'ok';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <ShieldCheck size={22} />
          </div>
          <div>
            <h1>BeaconSafe Fleet Radar</h1>
            <p>CAP-85 Canary Rollouts · Timelock · CAP-87 ML-DSA-44 Post-Quantum Veto</p>
          </div>
        </div>
        <div className="topbar-meta">
          <span className="pill cyan">
            <span className="dot" /> Protocol {snap.protocolVersion} · Testnet
          </span>
          <span className="pill">Ledger #{snap.latestLedger}</span>
          <span className={`pill ${interactive ? 'ok' : 'warn'}`}>
            {interactive ? 'Interactive Signer' : source === 'direct-rpc' ? 'Read-Only Live RPC' : 'No Local Keys'}
          </span>
          <button className="btn" onClick={() => void load(true)} disabled={Boolean(busy)}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </header>

      <div className={`banner ${bannerTone}`}>
        <div className="banner-left">
          {bannerTone === 'err' ? (
            <ShieldAlert size={19} />
          ) : bannerTone === 'warn' ? (
            <Lock size={19} />
          ) : (
            <CheckCircle2 size={19} />
          )}
          <strong>{snap.smokeCheck.summary}</strong>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {snap.controller.pqLocked && (
            <span className="pill err">
              <KeyRound size={12} /> PQ-LOCKED (Ed25519 blocked)
            </span>
          )}
          {snap.controller.paused && !snap.controller.pqLocked && (
            <span className="pill warn">PAUSED</span>
          )}
          {activeProp && (
            <span className="pill cyan">
              <Clock size={12} /> Proposal #{activeProp.id} · Timelock {etaRemaining > 0 ? `${etaRemaining}s left` : 'READY'}
            </span>
          )}
        </div>
      </div>

      <section className="actions-panel">
        <div className="section-head">
          <h2>Live Testnet Controls</h2>
          <span style={{ fontSize: '0.76rem', color: 'var(--dim)' }}>
            {interactive
              ? 'Buttons sign and broadcast real Soroban transactions via localhost:4177.'
              : 'Read-only mode — start "npm run server --prefix cli" locally to execute signed Testnet actions.'}
          </span>
        </div>
        <div className="actions-row">
          <button
            className="btn danger"
            disabled={!interactive || Boolean(busy) || snap.controller.paused || Boolean(activeProp) || onBuggyStable}
            onClick={() => void exec('propose-buggy', 'Propose v2-buggy (canary only)')}
          >
            <AlertTriangle size={13} /> {busy === 'propose-buggy' ? 'Sending...' : '1. Propose Buggy v2'}
          </button>

          <button
            className="btn warn"
            disabled={!interactive || Boolean(busy) || !activeProp}
            onClick={() => void exec('pq-veto', 'ML-DSA-44 PQ Guardian Veto', { proposalId: activeProp?.id })}
          >
            <KeyRound size={13} /> {busy === 'pq-veto' ? 'Signing...' : '2. PQ Veto (ML-DSA-44)'}
          </button>

          <button
            className="btn warn"
            disabled={!interactive || Boolean(busy) || !snap.controller.paused}
            onClick={() =>
              void exec(
                snap.controller.pqLocked ? 'pq-unpause' : 'unpause-admin',
                snap.controller.pqLocked ? 'PQ Guardian Unpause' : 'Admin Unpause',
              )
            }
          >
            <Unlock size={13} />{' '}
            {busy === 'pq-unpause' || busy === 'unpause-admin'
              ? 'Unpausing...'
              : snap.controller.pqLocked
                ? '3. PQ Unpause'
                : 'Unpause (Admin)'}
          </button>

          <button
            className="btn ok"
            disabled={!interactive || Boolean(busy) || snap.controller.paused || Boolean(activeProp) || onHealthyStable}
            onClick={() => void exec('propose-healthy', 'Propose v2-healthy (canary only)')}
          >
            <Zap size={13} /> {busy === 'propose-healthy' ? 'Sending...' : '4. Propose Healthy v2'}
          </button>

          <button
            className="btn ok"
            disabled={!interactive || Boolean(busy) || !activeProp || snap.controller.paused}
            onClick={() => void exec('promote', `Promote Proposal #${activeProp?.id} to Stable Fleet`, { proposalId: activeProp?.id })}
          >
            <ArrowRight size={13} />{' '}
            {busy === 'promote'
              ? 'Promoting...'
              : activeProp && etaRemaining > 0
                ? `5. Early Promote (${etaRemaining}s)`
                : '5. Promote Fleet (1 tx)'}
          </button>

          <button
            className="btn"
            disabled={!interactive || Boolean(busy) || !hasRollbackTarget}
            onClick={() => void exec('rollback-stable', 'Emergency 1-tx Fleet Rollback')}
          >
            <RotateCcw size={13} /> {busy === 'rollback-stable' ? 'Rolling back...' : 'Rollback (1 tx)'}
          </button>
        </div>

        {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
      </section>

      <section className="grid-main">
        <div className="card">
          <h3>
            <Activity size={17} style={{ color: 'var(--cyan)' }} /> Controller State
          </h3>
          <div className="kv">
            <div className="kv-row">
              <span className="kv-label">BeaconSafe ID</span>
              <span className="mono">
                <a href={snap.beaconsafeExplorerUrl} target="_blank" rel="noreferrer">
                  {short(snap.beaconsafeId, 8, 7)} <ExternalLink size={10} />
                </a>
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">CANARY ExternalRef</span>
              <span className="mono" style={{ color: snap.smokeCheck.canaryHealthy ? 'var(--emerald)' : 'var(--crimson)' }}>
                {snap.controller.canaryTagLabel}
                <br />
                <span style={{ color: 'var(--dim)' }}>{short(snap.controller.canaryWasm, 10, 8)}</span>
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">STABLE ExternalRef</span>
              <span className="mono" style={{ color: snap.smokeCheck.stableHealthy ? 'var(--emerald)' : 'var(--crimson)' }}>
                {snap.controller.stableTagLabel}
                <br />
                <span style={{ color: 'var(--dim)' }}>{short(snap.controller.stableWasm, 10, 8)}</span>
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Rollback Anchor</span>
              <span className="mono" style={{ color: 'var(--muted)' }}>
                {short(snap.controller.stablePrevWasm, 10, 8)}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Timelock Delay</span>
              <span className="mono">{snap.minDelaySecs}s (demo mode)</span>
            </div>
            <div className="kv-row">
              <span className="kv-label">PQ Guardian</span>
              <span className="mono">
                {snap.pqGuardianAlgo}
                <br />
                <span style={{ color: 'var(--dim)' }}>{snap.pqGuardianPublicKeyPreview}</span>
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-label">PQ Nonce</span>
              <span className="mono">{snap.controller.pqNonce}</span>
            </div>
            <div className="kv-row">
              <span className="kv-label">Vault Fleet</span>
              <span className="mono">{snap.controller.vaultCount} CAP-85 ExternalRef contracts</span>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="lane-block">
            <div className="lane-title">
              <span className="label">Canary Lane · Tag = "canary" (Blast Radius: 1 Vault)</span>
              <span className={`pill ${snap.smokeCheck.canaryHealthy ? 'ok' : 'err'}`}>
                {snap.controller.canaryTagLabel}
              </span>
            </div>
            <div className="vault-grid">
              {canaryVaults.map((v) => (
                <VaultCard key={v.address} vault={v} />
              ))}
            </div>
          </div>

          <div className="lane-block">
            <div className="lane-title">
              <span className="label">Production Fleet · Tag = "stable" (Atomic 1-tx Upgrade)</span>
              <span className={`pill ${snap.smokeCheck.stableHealthy ? 'ok' : 'err'}`}>
                {snap.controller.stableTagLabel}
              </span>
            </div>
            <div className="vault-grid">
              {stableVaults.map((v) => (
                <VaultCard key={v.address} vault={v} />
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="grid-bottom">
        <div className="card">
          <h3>
            <Clock size={17} style={{ color: 'var(--amber)' }} /> Upgrade Proposals
          </h3>
          {snap.proposals.length === 0 ? (
            <div className="empty">No proposals yet. Click "Propose Buggy v2" or "Propose Healthy v2" to start.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Release</th>
                  <th>WASM</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {snap.proposals.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">#{p.id}</td>
                    <td>{p.label}</td>
                    <td className="mono" style={{ color: 'var(--muted)' }}>
                      {short(p.newWasm, 8, 6)}
                    </td>
                    <td>
                      <span
                        className={`pill ${
                          p.status === 'Promoted'
                            ? 'ok'
                            : p.status === 'VetoedByPq'
                              ? 'err'
                              : p.status === 'CanaryActive'
                                ? 'cyan'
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
        </div>

        <div className="card">
          <h3>
            <ShieldCheck size={17} style={{ color: 'var(--emerald)' }} /> On-Chain Audit Trail (Stellar Testnet)
          </h3>
          {snap.txHistory.length === 0 ? (
            <div className="empty">No transactions logged yet.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Ledger</th>
                  <th>Tx Hash</th>
                </tr>
              </thead>
              <tbody>
                {snap.txHistory.slice(0, 12).map((tx) => (
                  <tr key={tx.hash}>
                    <td className="mono" style={{ textAlign: 'left' }}>
                      {tx.label}
                    </td>
                    <td className="mono" style={{ textAlign: 'left', color: 'var(--muted)' }}>
                      {tx.ledger}
                    </td>
                    <td className="mono" style={{ textAlign: 'left' }}>
                      <a href={tx.url} target="_blank" rel="noreferrer">
                        {short(tx.hash, 8, 6)} <ExternalLink size={10} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <footer className="footer">
        <span>BeaconSafe · MIT License · Satyam Choudhary (2026)</span>
        <span>Built for Stellar Hacks: Full Orbit · CAP-85 ExternalRef + CAP-87 ML-DSA-44</span>
      </footer>
    </div>
  );
}
