import { resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createDraftServer } from './http.js';
import { websiteOrigins } from '../connection.js';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const { server } = createDraftServer({
  dataDir: resolve(process.env.DATA_DIR || 'data'),
  allowedOrigins: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean) : websiteOrigins
});
server.listen(port, host, () => {
  console.log(`\nMovie Draft is ready: http://localhost:${port}`);
  if (host === '0.0.0.0') for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses || []) if (address.family === 'IPv4' && !address.internal) console.log(`Same Wi-Fi: http://${address.address}:${port}`);
  }
  console.log('Keep this window open during the draft. Press Ctrl+C to stop.\n');
});
server.on('error', error => { console.error(`Could not start: ${error.message}`); process.exitCode = 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); server.closeAllConnections(); });
