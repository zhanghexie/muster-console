import { readFile } from 'node:fs/promises';

const PATCHES = [
  {
    label: 'WSClient pending-socket state',
    before: `        this.wsConfig = new WSConfig();
        this.reconnectGeneration = 0;
        this.isConnecting = false;`,
    after: `        this.wsConfig = new WSConfig();
        this.reconnectGeneration = 0;
        this.pendingWsInstance = null;
        this.musterOpenSockets = new Set();
        this.isConnecting = false;`,
  },
  {
    label: 'WSClient pending-socket registration',
    before: `        if (!wsInstance) {
            return Promise.resolve(false);
        }
        return new Promise((resolve) => {`,
    after: `        if (!wsInstance) {
            return Promise.resolve(false);
        }
        this.pendingWsInstance = wsInstance;
        this.musterOpenSockets.add(wsInstance);
        wsInstance.once('close', () => this.musterOpenSockets.delete(wsInstance));
        return new Promise((resolve) => {`,
  },
  {
    label: 'WSClient pending-socket settlement',
    before: `                if (timer)
                    clearTimeout(timer);
                resolve(ok);`,
    after: `                if (timer)
                    clearTimeout(timer);
                if (this.pendingWsInstance === wsInstance)
                    this.pendingWsInstance = null;
                resolve(ok);`,
  },
  {
    label: 'WSClient detached socket cleanup',
    before: `    detachSocket(socket) {
        socket.removeAllListeners();`,
    after: `    detachSocket(socket) {
        socket.removeAllListeners();
        socket.once('close', () => this.musterOpenSockets.delete(socket));`,
  },
  {
    label: 'WSClient reconnect generation fences',
    before: `            const tryConnect = () => __awaiter(this, void 0, void 0, function* () {
                this.reconnectInfo.lastConnectTime = Date.now();
                const pullResult = yield this.pullConnectConfig();
                if (!pullResult.ok)
                    return pullResult;
                const connected = yield this.connect();
                if (!connected)
                    return { ok: false, retryable: true };
                this.communicate();
                return { ok: true };
            });`,
    after: `            const tryConnect = () => __awaiter(this, void 0, void 0, function* () {
                if (currentGeneration !== this.reconnectGeneration)
                    return { ok: false, retryable: false };
                this.reconnectInfo.lastConnectTime = Date.now();
                const pullResult = yield this.pullConnectConfig();
                if (currentGeneration !== this.reconnectGeneration)
                    return { ok: false, retryable: false };
                if (!pullResult.ok)
                    return pullResult;
                const connected = yield this.connect();
                if (currentGeneration !== this.reconnectGeneration)
                    return { ok: false, retryable: false };
                if (!connected)
                    return { ok: false, retryable: true };
                this.communicate();
                return { ok: true };
            });`,
  },
  {
    label: 'WSClient initial-connect cancellation fence',
    before: `                try {
                    result = yield tryConnect();
                }
                finally {
                    this.isConnecting = false;
                }
                if (this.closed) {`,
    after: `                try {
                    result = yield tryConnect();
                }
                finally {
                    if (currentGeneration === this.reconnectGeneration) {
                        this.isConnecting = false;
                    }
                }
                if (this.closed) {`,
  },
  {
    label: 'WSClient pending-socket close',
    before: `        const wsInstance = this.wsConfig.getWSInstance();
        if (wsInstance) {`,
    after: `        const pendingWsInstance = this.pendingWsInstance;
        if (pendingWsInstance) {
            this.pendingWsInstance = null;
            pendingWsInstance.removeAllListeners('open');
            try {
                if (force) {
                    pendingWsInstance.terminate();
                }
                else {
                    pendingWsInstance.close();
                }
            }
            catch ( /* best effort */_a) { /* best effort */ }
        }
        const wsInstance = this.wsConfig.getWSInstance();
        if (wsInstance) {`,
  },
  {
    label: 'WSClient confirmed socket shutdown',
    before: `    start(params) {
        return __awaiter(this, void 0, void 0, function* () {
            const { appId } = this.wsConfig.getClient();`,
    after: `    async closeAndWait(params = {}) {
        // close() fences SDK reconnects but may remove the socket's listeners
        // before Node has released it. Keep even the sockets still handshaking.
        const sockets = [...this.musterOpenSockets];
        this.close(params);
        await Promise.all(sockets.map(socket => {
            if (socket.readyState === 3) {
                this.musterOpenSockets.delete(socket);
                return;
            }
            return new Promise((resolve, reject) => {
                const cleanup = () => {
                    clearTimeout(timer);
                    socket.off('close', closed);
                };
                const closed = () => {
                    cleanup();
                    this.musterOpenSockets.delete(socket);
                    resolve();
                };
                const timer = setTimeout(() => {
                    cleanup();
                    reject(new Error('Feishu socket did not confirm shutdown'));
                }, 10000);
                socket.once('close', closed);
                try {
                    if (socket.readyState < 2) socket.terminate();
                    if (socket.readyState === 3) closed();
                } catch (error) {
                    cleanup();
                    reject(error);
                }
            });
        }));
    }
    start(params) {
        return __awaiter(this, void 0, void 0, function* () {
            const { appId } = this.wsConfig.getClient();`,
  },
  {
    label: 'WSClient idempotent start guard',
    before: `            const { eventDispatcher } = params;
            if (!eventDispatcher) {
                this.logger.warn('[ws]', 'client need to start with a eventDispatcher');
                return;
            }
            // Clear any terminal-error state left over from a previous session so`,
    after: `            const { eventDispatcher } = params;
            if (!eventDispatcher) {
                this.logger.warn('[ws]', 'client need to start with a eventDispatcher');
                return;
            }
            const liveWsInstance = this.wsConfig.getWSInstance();
            if (this.terminalError) {
                this.isConnecting = false;
            }
            if (this.isConnecting ||
                (liveWsInstance && liveWsInstance.readyState !== WebSocket.CLOSED)) {
                this.logger.debug('[ws]', 'start ignored because client is already connecting or connected');
                return;
            }
            // Clear any terminal-error state left over from a previous session so`,
  },
];

function replaceExactlyOnce(source, patch, sourcePath) {
  const matches = source.split(patch.before).length - 1;
  if (matches !== 1) {
    throw new Error(
      `${sourcePath}: expected exactly one reviewed ${patch.label} marker, found ${matches}`,
    );
  }
  return source.replace(patch.before, patch.after);
}

/**
 * Patch @larksuiteoapi/node-sdk 1.78.0's WSClient lifecycle.
 *
 * The SDK now handles discarded socket errors and checks the generation
 * after tryConnect. Keep its cleanup, track handshakes before open, and
 * fence the intermediate awaits so an obsolete attempt cannot open a new
 * socket or mark a newer attempt idle. Reinstall close tracking when the
 * SDK detaches its listeners before terminating a socket. Every
 * reviewed source fragment must match exactly once so an SDK source
 * change fails the build instead of silently losing the compatibility fix.
 */
export function patchLarkSdkHandshakeSource(source, sourcePath = 'Lark SDK') {
  return PATCHES.reduce(
    (patched, patch) => replaceExactlyOnce(patched, patch, sourcePath),
    source,
  );
}

export const larkSdkHandshakePatch = {
  name: 'dsh-lark-sdk-websocket-lifecycle-fix',
  setup(build) {
    build.onLoad({ filter: /@larksuiteoapi[\\/]node-sdk[\\/](es|lib)[\\/]index\.js$/ }, async ({ path }) => ({
      contents: patchLarkSdkHandshakeSource(await readFile(path, 'utf8'), path),
      loader: 'js',
    }));
  },
};
