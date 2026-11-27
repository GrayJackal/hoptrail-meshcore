import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DashboardServer } from './DashboardServer.js';
import { MeshSession } from './MeshSession.js';

const DEFAULT_HTTP_PORT = 8770;
const DEFAULT_DATA_DIRECTORY = join(homedir(), '.hoptrail-meshcore');
const FRONTEND_DIRECTORY = fileURLToPath(new URL('../../dist/frontend', import.meta.url));

const { values: options } = parseArgs({
  options: {
    'serial-port': { type: 'string' },
    'tcp-host': { type: 'string' },
    'tcp-port': { type: 'string' },
    'http-port': { type: 'string', default: String(DEFAULT_HTTP_PORT) },
    'listen-on-network': { type: 'boolean', default: false },
    'data-directory': { type: 'string', default: DEFAULT_DATA_DIRECTORY },
  },
});

const meshSession = new MeshSession({ dataDirectoryPath: options['data-directory'] });
meshSession.start();
if (options['serial-port']) await meshSession.saveSettingChanges({ connection: { kind: 'serial', serialPortPath: options['serial-port'] } });
else if (options['tcp-host']) await meshSession.saveSettingChanges({ connection: { kind: 'tcp', host: options['tcp-host'], port: Number(options['tcp-port'] ?? 5000) } });

const server = new DashboardServer({ meshSession, frontendDirectoryPath: FRONTEND_DIRECTORY, host: options['listen-on-network'] ? '0.0.0.0' : '127.0.0.1', port: Number(options['http-port']) });
const { url } = await server.start();
console.log(`HopTrail MeshCore: ${url}`);
console.log(`data directory: ${options['data-directory']}`);
meshSession.on('update', (update) => {
  if (update.type === 'connection-changed') console.log(update.connection.isConnected ? `connected to "${update.companion?.name}"` : `not connected${update.connection.problem ? `: ${update.connection.problem}` : ''}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.stop();
    meshSession.stop();
    process.exit(0);
  });
}
