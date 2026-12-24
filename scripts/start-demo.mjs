import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';

const api = spawn(npmBin, ['run', 'server', '--prefix', 'cli'], {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

// Wait for the local server, or the page would first show the bundled fleet.
for (let i = 0; i < 60; i++) {
  if (await fetch('http://127.0.0.1:4177/api/health').then((r) => r.ok, () => false)) break;
  await new Promise((r) => setTimeout(r, 500));
}

const web = spawn(npmBin, ['run', 'dev', '--prefix', 'web'], {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

console.log('[start-demo] Fleet Radar UI -> http://127.0.0.1:5173');
console.log('[start-demo] Local control API -> http://127.0.0.1:4177');

const cleanup = () => {
  api.kill('SIGTERM');
  web.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
