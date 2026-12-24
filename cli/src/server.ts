import http from 'node:http';
import {
  adminAbortCanary,
  emergencyRollbackStable,
  getFleetSnapshot,
  pqUnpause,
  pqVetoCanary,
  promoteToStable,
  proposeUpgrade,
  signerReady,
  unpauseAdmin,
} from './actions.js';

const PORT = Number(process.env.BEACONSAFE_API_PORT ?? '4177');
const HOST = '127.0.0.1'; // localhost only

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': 'http://127.0.0.1:5173',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

/** This server signs with the local keys, so other websites open in the same
 *  browser must not reach it: only our own page, and only by a local name. */
function isLocalPage(req: http.IncomingMessage): boolean {
  const local = (origin: string) => {
    try {
      return ['127.0.0.1', 'localhost'].includes(new URL(origin).hostname);
    } catch {
      return false;
    }
  };
  const { host, origin } = req.headers;
  return local(`http://${host}`) && (origin === undefined || local(origin));
}

const server = http.createServer(async (req, res) => {
  const url = req.url ?? '/';
  if (!isLocalPage(req)) {
    sendJson(res, 403, { ok: false, error: 'Only the local page may use this server' });
    return;
  }
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  try {
    if (req.method === 'GET' && url === '/api/health') {
      sendJson(res, 200, { ok: true, interactiveSignerReady: signerReady() });
      return;
    }

    if (req.method === 'GET' && url === '/api/snapshot') {
      const snapshot = await getFleetSnapshot();
      sendJson(res, 200, { interactiveSignerReady: signerReady(), snapshot });
      return;
    }

    if (req.method === 'POST' && url.startsWith('/api/action/')) {
      const action = url.slice('/api/action/'.length);
      const body = await readBody(req);
      let result: unknown;
      switch (action) {
        case 'propose-buggy':
          result = await proposeUpgrade('buggy');
          break;
        case 'propose-healthy':
          result = await proposeUpgrade('healthy');
          break;
        case 'pq-veto':
          result = await pqVetoCanary(body.proposalId ? String(body.proposalId) : undefined);
          break;
        case 'pq-unpause':
          result = await pqUnpause();
          break;
        case 'abort-canary':
          result = await adminAbortCanary(body.proposalId ? String(body.proposalId) : undefined);
          break;
        case 'promote':
          result = await promoteToStable(body.proposalId ? String(body.proposalId) : undefined);
          break;
        case 'rollback-stable':
          result = await emergencyRollbackStable();
          break;
        case 'unpause-admin':
          result = await unpauseAdmin();
          break;
        default:
          sendJson(res, 404, { error: `Unknown action: ${action}` });
          return;
      }
      const snapshot = await getFleetSnapshot();
      sendJson(res, 200, { ok: true, action, result, snapshot });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[server] ${req.method} ${url} -> ERROR:`, message);
    sendJson(res, 500, { ok: false, error: message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[server] BeaconSafe local control API listening at http://${HOST}:${PORT}`);
  console.log(`[server] Interactive Testnet signer ready: ${signerReady()}`);
});
