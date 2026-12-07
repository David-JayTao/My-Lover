/**
 * scripts/dev.mjs — supervised dev server for long sessions.
 *
 * On Windows, file watchers can still be killed by external tooling (antivirus,
 * editors, atomic writes). This wrapper restarts Vite immediately so a 30-minute
 * screenshot session never dies because of a transient watch error.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const port = process.env.PORT || '5175';

let child = null;
let stopping = false;

function start() {
  if (stopping) return;
  child = spawn(process.execPath, [viteBin, '--port', port, '--host', '127.0.0.1'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '1' },
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.log(`[dev] vite exited (${code ?? signal}) — restarting in 600ms`);
    setTimeout(start, 600);
  });
}

process.on('SIGINT', () => {
  stopping = true;
  child?.kill();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopping = true;
  child?.kill();
  process.exit(0);
});

start();
