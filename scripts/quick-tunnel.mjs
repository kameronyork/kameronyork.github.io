import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('./', import.meta.url));
const toolsDir = resolve(root, '.cache');
const digest = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function installTunnel({ signal } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('The bundled host supports Windows x64. See README.md for manual setup.');
  }
  const executable = resolve(toolsDir, 'runtime/cloudflared.exe');
  try {
    if (hash(await readFile(executable)) !== digest) throw new Error('Cached tunnel tool is damaged. Remove scripts/.cache/runtime and run the project launcher again.');
    return executable;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  await new Promise((accept, reject) => {
    const setup = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve(root, 'windows-runtime.ps1')], { windowsHide: true, stdio: 'inherit', signal });
    setup.once('error', reject);
    setup.once('exit', code => code === 0 ? accept() : reject(new Error('Could not prepare the bundled runtime. Run the project launcher.')));
  });
  if (hash(await readFile(executable)) !== digest) throw new Error('Bundled tunnel checksum did not match.');
  return executable;
}

// The app binds only to loopback. Only this app's HTTP service is forwarded.
// Keep process ownership here so a failed tunnel or Ctrl+C also stops the app.
export async function startInternetServer({
  server, executable, prefixArgs = [], port = 3000,
  configDir = toolsDir, startupTimeout = 90000,
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
  await mkdir(configDir, { recursive: true });
  const config = resolve(configDir, 'quick-tunnel.yml');
  // Explicit config prevents a pre-existing user-level named tunnel config
  // from selecting a different service. It contains no credentials.
  await writeFile(config, '# Account-free Quick Tunnel\n');
  try {
    await new Promise((accept, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); accept(); });
    });
  } catch (error) {
    server.close();
    if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use. Stop the other host, then retry.`);
    throw error;
  }

  let finish, acceptUrl, rejectUrl, stopping = false, stopPromise, timer;
  const closed = new Promise(resolve => { finish = resolve; });
  const ready = new Promise((resolve, reject) => { acceptUrl = resolve; rejectUrl = reject; });
  // A caller may be arranging cleanup before awaiting readiness.
  ready.catch(() => {});
  const localUrl = `http://127.0.0.1:${server.address().port}`;
  let tunnel;
  try {
    tunnel = spawn(executable, [...prefixArgs, 'tunnel', '--config', config, '--no-autoupdate', '--protocol', 'http2', '--url', localUrl], {
      cwd: configDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) { server.close(); server.closeAllConnections(); throw error; }
  const tunnelClosed = new Promise(resolve => tunnel.once('close', resolve));
  const stop = error => {
    if (stopping) return stopPromise;
    stopping = true;
    clearTimeout(timer);
    rejectUrl(error || new Error('Internet hosting stopped.'));
    stopPromise = (async () => {
      if (tunnel.exitCode === null && tunnel.signalCode === null) tunnel.kill();
      const forceStop = setTimeout(() => tunnel.kill('SIGKILL'), 3000);
      await Promise.all([
        tunnelClosed,
        new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
      ]);
      clearTimeout(forceStop);
      finish(error);
    })();
    return stopPromise;
  };
  let output = '', publicUrl, registered = false;
  const receive = data => {
    output = (output + data.toString()).slice(-16000);
    publicUrl ||= output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0];
    registered ||= output.includes('Registered tunnel connection');
    if (publicUrl && registered) { clearTimeout(timer); acceptUrl(publicUrl); }
  };
  tunnel.stdout.on('data', receive);
  tunnel.stderr.on('data', receive);
  tunnel.once('error', error => { void stop(new Error(`Could not run the tunnel tool: ${error.message}`)); });
  tunnel.once('close', code => {
    if (!stopping) void stop(new Error(`The internet tunnel stopped (exit ${code}). Restart the launcher to get a new link.\n${output.slice(-4000)}`));
  });
  server.on('error', error => { void stop(error); });
  timer = setTimeout(() => { void stop(new Error(`The tunnel did not connect within ${startupTimeout / 1000} seconds. Check your connection, VPN, or firewall.\n${output.slice(-4000)}`)); }, startupTimeout);
  return { ready, closed, stop, localUrl, tunnel, get diagnostics() { return output; } };
}

export async function checkPublicAddress(url, { signal, timeout = 120000, healthPath = '/api/health' } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const combined = AbortSignal.any([deadline, ...(signal ? [signal] : [])]);
  let lastError;
  while (!combined.aborted) {
    try {
      const response = await fetch(new URL(healthPath, url), { signal: AbortSignal.any([combined, AbortSignal.timeout(5000)]), cache: 'no-store' });
      if (response.ok && (await response.json()).ok === true) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = error.cause?.code || error.message; }
    try { await delay(1500, undefined, { signal: combined }); } catch { break; }
  }
  if (signal?.aborted) throw signal.reason;
  throw new Error(`The tunnel connected, but its public address could not be reached (${lastError || 'timeout'}). Check DNS, your connection, or VPN settings and retry. A usable share link has not been verified.`);
}
