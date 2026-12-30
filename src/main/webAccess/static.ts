import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';

// Both regular web access and isolated SSH windows serve the renderer bundled with this app.
const STATIC_ROOT = path.resolve(__dirname, '../renderer');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
};

export function sendText(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

export async function serveStatic(pathname: string, res: http.ServerResponse): Promise<boolean> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad Request');
    return true;
  }
  const joined = path.resolve(STATIC_ROOT, '.' + (/^[\\/]/.test(decoded) ? decoded : `/${decoded}`));
  if (joined !== STATIC_ROOT && !joined.startsWith(STATIC_ROOT + path.sep)) {
    sendText(res, 403, 'Forbidden');
    return true;
  }
  // The renderer directory may already exist while the first build has not emitted its entry yet.
  let file = decoded === '/' ? path.join(STATIC_ROOT, 'index.html') : joined;
  try {
    const st = await fsp.stat(file).catch(() => null);
    if (!st) {
      if (decoded === '/' || decoded === '/index.html') {
        return false; // 交给调用方走 dev fallback
      }
      sendText(res, 404, 'Not Found');
      return true;
    }
    if (st.isDirectory()) file = path.join(file, 'index.html');
    const body = await fsp.readFile(file);
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      // 资产带内容 hash，可长缓存；入口 html 必须 no-cache 保证升级即生效
      'Cache-Control': decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
    });
    res.end(body);
    return true;
  } catch (err) {
    console.error('[web-access] static', decoded, err);
    sendText(res, 500, 'Internal Error');
    return true;
  }
}
