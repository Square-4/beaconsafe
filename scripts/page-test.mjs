// npm run test:page: a visitor's eight steps, clicked in a real browser on real Testnet.
//
//   npm run test:page                 tests web/dist (npm run build --prefix web)
//   npm run test:page -- <url>        tests a deployed page instead
//
// Needs Edge or Chrome; set BROWSER_PATH if it is somewhere unusual.
// SHOTS=<folder> also saves screenshots.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
const browserPath = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && existsSync(p));
if (!browserPath) throw new Error('no Edge or Chrome found, set BROWSER_PATH');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = Date.now();
const log = (line) => console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(4)} s  ${line}`);

async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(300);
  }
}

function serveDist() {
  if (!existsSync(path.join(dist, 'index.html'))) throw new Error('no web/dist, run: npm run build --prefix web');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const server = http.createServer((req, res) => {
    const file = path.join(dist, new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html'));
    if (!file.startsWith(dist) || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const server = process.argv[2] ? null : await serveDist();
const url = process.argv[2] ?? `http://127.0.0.1:${server.address().port}/`;
const profile = mkdtempSync(path.join(tmpdir(), 'beaconsafe-page-'));
const child = spawn(
  browserPath,
  ['--headless=new', '--remote-debugging-port=9377', `--user-data-dir=${profile}`, '--window-size=1200,900', '--no-first-run', 'about:blank'],
  { stdio: 'ignore' },
);

let close = async () => {};
try {
  const target = await until('the browser to start', async () => {
    const list = await (await fetch('http://127.0.0.1:9377/json')).json();
    return list.find((t) => t.type === 'page');
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => Object.assign(socket, { onopen: resolve, onerror: reject }));
  let id = 0;
  const pending = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
    if (!m.id) return;
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(m.error.message));
    else resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  close = () => Promise.race([send('Browser.close').catch(() => {}), sleep(3000)]);
  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const text = () => run('document.body.innerText');
  const press = (label, seconds = 60) =>
    until(
      `the button "${label}"`,
      () =>
        run(`(() => {
          const b = [...document.querySelectorAll('button')].find((b) => !b.disabled && b.innerText.trim() === ${JSON.stringify(label)});
          b?.click();
          return Boolean(b);
        })()`),
      seconds,
    );
  /** Wait for a text, and give up at once if the page reports a problem. */
  const sees = async (what, seconds = 60) => {
    const seen = await until(
      `"${what}"`,
      async () => {
        const problem = await run(`document.querySelector('.problem')?.innerText ?? ''`);
        return problem ? { problem } : (await text()).includes(what);
      },
      seconds,
    );
    if (seen.problem) throw new Error(`the page says: ${seen.problem}`);
  };
  const vaults = () =>
    run(`[...document.querySelectorAll('section table')[0].querySelectorAll('tbody tr')]
      .map((r) => [...r.cells].map((c) => c.innerText.trim())).map((c) => [c[0], c[3], c[4], c[5], c[6]].join(' ')).join(' | ')`);
  const shot = async (name) => {
    if (!process.env.SHOTS) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(path.join(process.env.SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await sees('Our published vaults');
  log('the published vaults show up');
  await shot('0-intro');

  await press('Get my own vaults');
  await sleep(6000);
  await shot('0-opening');
  await sees('step 1 of 8', 180);
  log(`own vaults are open: ${await vaults()}`);

  const all = (v) => ['canary-01', 'prod-alpha', 'prod-beta', 'prod-gamma'].map((name, i) => `${name} ${v[i]}`).join(' | ');
  const V1 = 'v1 0.25%', V2 = 'v2 0.15%', BAD = 'v2 95.00%';
  const state = (codes, alpha) =>
    all(codes.map((c, i) => `${c} ${[1000, alpha, 5000, 10000][i]} ${c === BAD ? 'failed' : 'healthy'}`));
  const steps = [
    ['Release it', 'The other three vaults did not change', state([BAD, V1, V1, V1], 2500)],
    ['Withdraw from both', 'refused, FeeInvariantViolation', state([BAD, V1, V1, V1], 2400)],
    ['Sign the veto', 'new releases are locked', state([V1, V1, V1, V1], 2400)],
    ['Unlock with the admin key', 'refused, PqLockActive', state([V1, V1, V1, V1], 2400)],
    ['Unlock with the guardian key', 'New releases are possible again', state([V1, V1, V1, V1], 2400)],
    ['Release it, then skip the wait', 'refused, TimelockActive', state([V2, V1, V1, V1], 2400)],
    ['Update the other three', 'every balance is the same', state([V2, V2, V2, V2], 2400)],
    ['Put everyone back', 'the money is still there', state([V1, V1, V1, V1], 2400)],
  ];
  for (const [i, [button, after, expected]] of steps.entries()) {
    await press(button, 90);
    await sees(after, 120);
    const now = await vaults();
    if (now !== expected) throw new Error(`after "${button}"\n  expected ${expected}\n  got      ${now}`);
    log(`${i + 1}. ${button}: as expected`);
    await shot(`${i + 1}-step`);
  }

  // The steps are done, so the visitor's own buttons work. They also survive a reload.
  await send('Page.reload');
  await sees('all steps done');
  await press('Unpause');
  await sees('admin unpause confirmed');
  await press('Stage v2-healthy');
  await sees('stage v2-healthy confirmed');
  log('after a reload the vaults are still here, and the free buttons work');

  await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  const wide = await run('document.documentElement.scrollWidth');
  if (wide > 375) throw new Error(`the page is ${wide} px wide on a 375 px phone`);
  await shot('9-phone-done');
  await press('Close them');
  await sees('Our published vaults');
  await shot('9-phone-intro');
  log('fits a phone screen');

  if (errors.length) throw new Error(`errors in the page:\n${errors.join('\n')}`);
  console.log('\nEvery step ended as expected.');
} catch (err) {
  console.error(`\nFAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  await close();
  child.kill();
  server?.close();
  await sleep(1000);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.warn(`could not delete ${profile}: ${e.code}`); // Windows can hold on to the files a while longer
  }
}
