import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer } from 'ws';

const LOCAL_ONLY_HOST = '127.0.0.1';
const SESSION_SOCKET_PATH = '/session';
const NODE_DIRECTORY_PATH = '/node-directory.json';
const LOOPBACK_HOST_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const COMMAND_METHOD_NAMES = new Set([
  'sendChannelMessage', 'sendDirectMessage', 'addContactFromLinkOrPublicKey', 'addHashtagChannel', 'addPrivateChannel', 'removeChannel', 'listSerialPorts', 'saveSettingChanges',
  'inspectRadioForSetup', 'listUf2BootloaderDrives', 'listRadioPresets', 'installFirmware', 'applyRadioSetup', 'sendAdvertToMesh',
  'logInToOwnRepeater', 'logOutOfOwnRepeater', 'readOwnRepeaterStatusNow', 'searchForNeighboursOfOwnRepeater', 'testReachOfOwnRepeaterToNeighbour', 'searchForNodesInDirectRangeOfRadio',
]);

// The server gives the user interface to a browser window and carries the session data over one WebSocket.
// It listens on this computer only, unless the caller gives a different host.
export class DashboardServer {
  constructor({ meshSession, frontendDirectoryPath, host = LOCAL_ONLY_HOST, port = 0 }) {
    this.meshSession = meshSession;
    this.frontendDirectoryPath = normalize(frontendDirectoryPath);
    this.host = host;
    this.port = port;
    this.httpServer = null;
    this.webSocketServer = null;
    this.sendUpdateToEachPage = (update) => this.broadcast(update);
  }

  start() {
    this.httpServer = createServer((request, response) => this.serveFrontendFile(request, response));
    this.webSocketServer = new WebSocketServer({ noServer: true });
    this.httpServer.on('upgrade', (request, socket, head) => {
      if (this.readRequestPath(request) !== SESSION_SOCKET_PATH || !this.isRequestForAllowedHostName(request) || !this.isRequestFromOwnPage(request)) {
        socket.destroy();
        return;
      }
      this.webSocketServer.handleUpgrade(request, socket, head, (webSocket) => this.attachPage(webSocket));
    });
    this.meshSession.on('update', this.sendUpdateToEachPage);
    return new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(this.port, this.host, () => {
        this.port = this.httpServer.address().port;
        resolve({ port: this.port, url: `http://${this.host === '0.0.0.0' ? 'localhost' : this.host}:${this.port}/` });
      });
    });
  }

  stop() {
    this.meshSession.off('update', this.sendUpdateToEachPage);
    for (const webSocket of this.webSocketServer?.clients ?? []) webSocket.terminate();
    this.webSocketServer?.close();
    this.httpServer?.close();
  }

  // A web page on another site can try to open the socket of this server. The browser states the origin of the
  // page, and only a page that this server gave is accepted.
  isRequestFromOwnPage(request) {
    const origin = request.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === request.headers.host;
    } catch {
      return false;
    }
  }

  // A site on the internet can point its own name at this computer. Such a request names that site as the host.
  // So the server accepts only a loopback host name while it listens on this computer only.
  isRequestForAllowedHostName(request) {
    if (this.host !== LOCAL_ONLY_HOST) return true;
    try {
      return LOOPBACK_HOST_NAMES.has(new URL(`http://${request.headers.host}`).hostname);
    } catch {
      return false;
    }
  }

  readRequestPath(request) {
    try {
      return decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    } catch {
      return null;
    }
  }

  serveFrontendFile(request, response) {
    const requestPath = this.readRequestPath(request);
    if (requestPath === null || !this.isRequestForAllowedHostName(request)) {
      response.writeHead(requestPath === null ? 400 : 403, { 'Content-Type': 'text/plain' }).end(requestPath === null ? 'Bad request' : 'Forbidden');
      return;
    }
    if (request.method === 'GET' && requestPath === NODE_DIRECTORY_PATH) {
      response.writeHead(200, { 'Content-Type': CONTENT_TYPES['.json'], 'Cache-Control': 'no-store' }).end(this.meshSession.readPublicNodeDirectoryJsonText());
      return;
    }
    const filePath = normalize(join(this.frontendDirectoryPath, requestPath === '/' ? 'index.html' : requestPath));
    const isInsideFrontendDirectory = filePath === this.frontendDirectoryPath || filePath.startsWith(this.frontendDirectoryPath + sep);
    if (request.method !== 'GET' || !isInsideFrontendDirectory || !existsSync(filePath) || !statSync(filePath).isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    createReadStream(filePath).pipe(response);
  }

  attachPage(webSocket) {
    webSocket.send(JSON.stringify({ type: 'snapshot', snapshot: this.meshSession.buildSnapshot() }));
    webSocket.on('message', (data) => this.runCommandFromPage(webSocket, data));
  }

  async runCommandFromPage(webSocket, data) {
    let request;
    try {
      request = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (request?.type !== 'command' || !COMMAND_METHOD_NAMES.has(request.name)) return;
    let reply;
    try {
      reply = { type: 'command-result', commandId: request.commandId, ok: true, result: await this.meshSession[request.name](request.parameters ?? {}) };
    } catch (error) {
      reply = { type: 'command-result', commandId: request.commandId, ok: false, error: error?.message ?? String(error) };
    }
    if (webSocket.readyState === webSocket.OPEN) webSocket.send(JSON.stringify(reply));
  }

  broadcast(update) {
    const text = JSON.stringify(update);
    for (const webSocket of this.webSocketServer?.clients ?? []) if (webSocket.readyState === webSocket.OPEN) webSocket.send(text);
  }
}
