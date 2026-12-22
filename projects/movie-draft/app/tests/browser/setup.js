import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename } from 'node:path';

export default async function setup() {
  const url = 'http://127.0.0.1:3100/api/health';
  let occupied = false;
  try { await fetch(url, { signal: AbortSignal.timeout(500) }); occupied = true; } catch {}
  if (occupied) throw new Error('Port 3100 is already in use. Stop that server before browser testing.');
  const dataDir = mkdtempSync(join(tmpdir(), 'movie-draft-browser-'));
  // Launch the actual Node process, avoiding a Windows shell tree that can linger on teardown.
  const child = spawn(process.execPath, ['host/index.js'], {
    cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '3100', HOST: '127.0.0.1', DATA_DIR: dataDir }
  });
  let output = '', spawnError;
  child.stdout.on('data', data => { output = (output + data).slice(-4000); });
  child.stderr.on('data', data => { output = (output + data).slice(-4000); });
  child.on('error', error => { spawnError = error; });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null && !spawnError) {
      const exited = once(child, 'exit');
      child.kill();
      const fallback = setTimeout(() => child.kill('SIGKILL'), 3000);
      try { await exited; } finally { clearTimeout(fallback); }
    }
    if (dirname(resolve(dataDir)) !== resolve(tmpdir()) || !basename(dataDir).startsWith('movie-draft-browser-')) throw new Error('Unexpected test data path.');
    rmSync(dataDir, { recursive: true, force: true });
  };
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(`Test server exited: ${output}`);
      try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return stop; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Test server failed to start: ${output}`);
  } catch (error) { await stop(); throw error; }
}
