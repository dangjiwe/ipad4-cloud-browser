'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const { createAuthManager } = require('./crypto-auth.js');
const { generateMobileConfig, loadBundledRootCerts } = require('./certs/mobileconfig.js');
const { SPEED_DIAL_SITES, QUALITY_PRESETS } = require('./browser/tab-manager.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setCorsHeaders(res);
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_err) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch (_e) {
        out[k] = v;
      }
    }
  }
  return out;
}

function isLoopbackAddress(addr) {
  const s = String(addr || '');
  return s === '127.0.0.1' || s === '::1' || s === '::ffff:127.0.0.1';
}

function extractClientIp(req) {
  const remote = (req && req.socket && req.socket.remoteAddress) || 'unknown';
  if (!isLoopbackAddress(remote)) {
    return remote;
  }
  const headers = (req && req.headers) || {};
  const cfIp = headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim();
  }
  const xff = headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const hops = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      return hops[hops.length - 1];
    }
  }
  return remote;
}

function isLocalOriginAllowed(originHeader) {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === '::1';
  } catch (_e) {
    return false;
  }
}

function extractAuthToken(req, parsedUrl) {
  const authHeader = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  const queryToken = parsedUrl.searchParams.get('token');
  if (queryToken) {
    return queryToken;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.ipad4_token) {
    return cookies.ipad4_token;
  }
  return '';
}

function createHybridServer({
  password,
  tabManager,
  videoService,
  audioService,
  publicDir = path.join(__dirname, '..', 'public'),
  idleMinutes = 20,
  onSleepRequested,
  setupRouter = null,
  allowRemoteSetup = false
}) {
  const auth = createAuthManager({ password });
  let lastActivityAt = Date.now();
  let idleSleepTriggeredForCycle = false;
  let idleTimer = null;
  let unsubscribeTabEvents = null;

  function markActivity() {
    lastActivityAt = Date.now();
    idleSleepTriggeredForCycle = false;
  }

  async function dispatchCommand(cmd) {
    if (!tabManager) {
      throw new Error('BROWSER_NOT_READY');
    }
    const type = cmd && cmd.type;
    if (type !== 'ack') {
      markActivity();
    }
    switch (type) {
      case 'ack':
        tabManager.ackClientFrame(cmd.seq);
        return { acked: cmd.seq };
      case 'tap':
        return tabManager.handleTap(cmd.x, cmd.y);
      case 'rightClick':
        await tabManager.handleRightClick(cmd.x, cmd.y);
        return { ok: true };
      case 'wheel':
        await tabManager.handleWheel(cmd.deltaX, cmd.deltaY);
        return { ok: true };
      case 'insertText':
        await tabManager.insertText(cmd.text);
        return { ok: true };
      case 'pressKey':
        await tabManager.pressKey(cmd.key);
        return { ok: true };
      case 'navigate':
        return tabManager.navigate(cmd.url);
      case 'back':
        await tabManager.goBack();
        return { ok: true };
      case 'forward':
        await tabManager.goForward();
        return { ok: true };
      case 'reload':
        await tabManager.reload();
        return { ok: true };
      case 'newTab':
        return tabManager.createTab(cmd.url);
      case 'switchTab':
        return tabManager.switchTab(cmd.tabId);
      case 'closeTab':
        return tabManager.closeTab(cmd.tabId);
      case 'quality':
        return tabManager.setQualityPreset(cmd.preset, cmd.orientation);
      case 'zoom':
        return { zoom: await tabManager.setZoom(cmd.factor) };
      default:
        throw new Error('UNKNOWN_COMMAND');
    }
  }

  function serveStaticFile(pathname, res) {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (rel.includes('..')) {
      sendJson(res, 400, { ok: false, error: 'BAD_PATH' });
      return;
    }
    const fullPath = path.resolve(publicDir, rel);
    const baseResolved = path.resolve(publicDir);
    if (fullPath !== baseResolved && !fullPath.startsWith(baseResolved + path.sep)) {
      sendJson(res, 400, { ok: false, error: 'BAD_PATH' });
      return;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(fullPath);
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch (_e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'BAD_URL' }));
      return;
    }
    const pathname = parsedUrl.pathname;

    // Localhost-restricted Setup Wizard routes (NO wildcard CORS!)
    if (pathname === '/setup' || pathname.startsWith('/api/setup/')) {
      const remoteAddr = req.socket && req.socket.remoteAddress;
      const hasForwarded = Boolean(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip']);
      if (
        !allowRemoteSetup &&
        (!isLoopbackAddress(remoteAddr) || hasForwarded || !isLocalOriginAllowed(req.headers.origin))
      ) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'SETUP_LOCALHOST_ONLY' }));
        return;
      }
      if (setupRouter) {
        const handled = await setupRouter(req, res, parsedUrl);
        if (handled) return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'SETUP_DISABLED' }));
      return;
    }

    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      const audioStatus = audioService ? await audioService.getStatus() : { available: false };
      sendJson(res, 200, {
        ok: true,
        authRequired: true,
        mode: 'hybrid',
        audioAvailable: Boolean(audioStatus.available),
        speedDial: SPEED_DIAL_SITES,
        presets: Object.keys(QUALITY_PRESETS)
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/certs.mobileconfig') {
      const xml = generateMobileConfig();
      const buf = Buffer.from(xml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config',
        'Content-Disposition': 'attachment; filename="ipad4-modern-certs.mobileconfig"',
        'Content-Length': buf.length
      });
      res.end(buf);
      return;
    }

    const cerMatch = pathname.match(/^\/certs\/root\/([a-zA-Z0-9_-]+)\.cer$/);
    if (req.method === 'GET' && cerMatch) {
      const certs = loadBundledRootCerts();
      const found = certs.find((c) => c.id === cerMatch[1]);
      if (!found) {
        sendJson(res, 404, { ok: false, error: 'CERT_NOT_FOUND' });
        return;
      }
      const derBuf = Buffer.from(found.derBase64, 'base64');
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': `attachment; filename="${found.id}.cer"`,
        'Content-Length': derBuf.length
      });
      res.end(derBuf);
      return;
    }

    if (req.method === 'GET' && pathname === '/ca') {
      const certs = loadBundledRootCerts();
      const itemsHtml = certs
        .map(
          (c) =>
            `<li style="margin:8px 0;"><a href="/certs/root/${c.id}.cer" style="color:#58a6ff;font-size:16px;">Cài lẻ: ${c.commonName} (${c.id}.cer)</a></li>`
        )
        .join('');
      const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Cài Chứng chỉ HTTPS cho iPad 4 (iOS 8.4.1)</title>
</head>
<body style="background:#0d1117;color:#e6edf3;font-family:Helvetica,Arial,sans-serif;padding:24px;line-height:1.5;">
  <div style="max-width:600px;margin:0 auto;background:#161b22;border:1px solid #30363d;border-radius:12px;padding:24px;">
    <h1 style="margin-top:0;color:#3fb950;font-size:22px;">Đã kết nối Wi-Fi thành công với máy tính!</h1>
    <p style="font-size:16px;">Bấm nút màu xanh bên dưới để cài trọn bộ 20 chứng chỉ HTTPS hiện đại cho iOS 8.4.1:</p>
    <p style="margin:20px 0;">
      <a href="/certs.mobileconfig" style="display:block;text-align:center;background:#238636;color:#ffffff;text-decoration:none;font-weight:bold;font-size:18px;padding:16px;border-radius:10px;">
        Bấm vào đây để Cài Bộ Chứng Chỉ (.mobileconfig)
      </a>
    </p>
    <p style="font-size:14px;color:#8b949e;">Sau khi bấm, màn hình Cài đặt của iPad sẽ tự bật lên &rarr; bấm <strong>Cài đặt (Install)</strong> &rarr; nhập mật mã mở khóa iPad (nếu có) &rarr; bấm <strong>Cài đặt</strong>.</p>
    <hr style="border:none;border-top:1px solid #30363d;margin:20px 0;">
    <p style="font-size:14px;color:#8b949e;">Dự phòng (nếu máy đã jailbreak chặn gói gộp, bạn có thể bấm cài lẻ từng chứng chỉ bên dưới):</p>
    <ul>${itemsHtml}</ul>
  </div>
</body>
</html>`;
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length
      });
      res.end(buf);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      try {
        const body = await readJsonBody(req);
        const ip = extractClientIp(req);
        const loginRes = auth.login(body.password, ip);
        if (!loginRes.ok) {
          sendJson(res, loginRes.status, { ok: false, error: loginRes.error });
          return;
        }
        markActivity();
        const isSecure = req.headers['x-forwarded-proto'] === 'https';
        const cookieFlags = `ipad4_token=${encodeURIComponent(loginRes.token)}; Path=/; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`;
        sendJson(
          res,
          200,
          { ok: true, token: loginRes.token, expiresAt: loginRes.expiresAt },
          { 'Set-Cookie': cookieFlags }
        );
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    // Protected API routes
    if (pathname.startsWith('/api/')) {
      const token = extractAuthToken(req, parsedUrl);
      if (!auth.verifyToken(token)) {
        sendJson(res, 401, { ok: false, error: 'UNAUTHORIZED' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/fallback/poll') {
        const since = Number(parsedUrl.searchParams.get('since') || 0);
        const latest = tabManager ? tabManager.getLatestFrame() : null;
        const frame = latest && latest.seq > since ? latest : null;
        const audioStatus = audioService ? await audioService.getStatus() : { available: false };
        sendJson(res, 200, {
          ok: true,
          tabs: tabManager ? tabManager.listTabs() : [],
          frame,
          audioAvailable: Boolean(audioStatus.available)
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/fallback/input') {
        try {
          const cmd = await readJsonBody(req);
          const result = await dispatchCommand(cmd);
          sendJson(res, 200, { ok: true, result, tabs: tabManager ? tabManager.listTabs() : [] });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return;
      }

      markActivity();

      const stopMatch = pathname.match(/^\/api\/video\/stop\/([a-zA-Z0-9_-]+)$/);
      if (req.method === 'POST' && stopMatch) {
        if (videoService && typeof videoService.stopVideo === 'function') {
          videoService.stopVideo(stopMatch[1]);
        }
        sendJson(res, 200, { ok: true, stopped: stopMatch[1] });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/video/prepare') {
        try {
          const body = await readJsonBody(req);
          if (tabManager) {
            await tabManager.pauseTabVideos();
          }
          const ctx = tabManager
            ? await tabManager.getActivePageVideoContext()
            : { pageUrl: body.url || '', domVideoSrc: null, title: '' };
          const cookieContent = tabManager ? await tabManager.exportNetscapeCookies() : '';
          const prep = await videoService.prepareVideo({
            pageUrl: body.url || ctx.pageUrl,
            domVideoSrc: ctx.domVideoSrc,
            cookieContent
          });
          const playUrl = `${prep.playPath}?token=${encodeURIComponent(token)}`;
          sendJson(res, 200, {
            ok: true,
            videoId: prep.videoId,
            mode: prep.mode,
            title: prep.title || ctx.title,
            playUrl
          });
        } catch (err) {
          sendJson(res, 422, { ok: false, error: err.message || 'VIDEO_PREPARE_FAILED' });
        }
        return;
      }

      const proxyMatch = pathname.match(/^\/api\/video\/proxy\/([a-zA-Z0-9_-]+)$/);
      if (req.method === 'GET' && proxyMatch) {
        videoService.proxyMp4Stream(proxyMatch[1], req, res);
        return;
      }

      const hlsMatch = pathname.match(/^\/api\/video\/hls\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9._-]+)$/);
      if (req.method === 'GET' && hlsMatch) {
        const videoId = hlsMatch[1];
        const fileName = hlsMatch[2];
        if (fileName.endsWith('.m3u8')) {
          const encodedTok = encodeURIComponent(token);
          const wrappedRes = {
            _status: 200,
            _headers: {},
            writeHead(code, headers) {
              this._status = code;
              this._headers = { ...(headers || {}) };
            },
            end(buf) {
              if (this._status !== 200 || !buf) {
                res.writeHead(this._status, this._headers);
                res.end(buf);
                return;
              }
              const rawText = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
              const rewritten = rawText
                .split('\n')
                .map((line) => {
                  const trimmed = line.trim();
                  if (trimmed && !trimmed.startsWith('#') && !trimmed.includes('token=')) {
                    const sep = trimmed.includes('?') ? '&' : '?';
                    return `${trimmed}${sep}token=${encodedTok}`;
                  }
                  return line;
                })
                .join('\n');
              const outBuf = Buffer.from(rewritten, 'utf8');
              delete this._headers['Content-Length'];
              delete this._headers['content-length'];
              res.writeHead(200, {
                ...this._headers,
                'Content-Length': outBuf.length,
                'Access-Control-Allow-Origin': '*'
              });
              res.end(outBuf);
            }
          };
          videoService.serveHlsFile(videoId, fileName, wrappedRes);
          return;
        }
        videoService.serveHlsFile(videoId, fileName, res);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/audio.mp3') {
        await audioService.streamMp3(req, res);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/system/sleep') {
        sendJson(res, 200, { ok: true, sleeping: true });
        if (typeof onSleepRequested === 'function') {
          Promise.resolve(onSleepRequested('manual')).catch(() => {});
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: 'API_NOT_FOUND' });
      return;
    }

    if (req.method === 'GET') {
      serveStaticFile(pathname, res);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'NOT_FOUND' });
  });

  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Set();

  server.on('upgrade', (req, socket, head) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch (_e) {
      socket.destroy();
      return;
    }
    if (parsedUrl.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const token = extractAuthToken(req, parsedUrl);
    if (!auth.verifyToken(token)) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.close(4401, 'UNAUTHORIZED');
      });
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws) => {
    markActivity();
    wsClients.add(ws);

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch (_e) {
        return;
      }
      try {
        await dispatchCommand(msg);
      } catch (err) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', error: err.message }));
        }
      }
    });

    ws.on('close', () => {
      wsClients.delete(ws);
    });

    const audioStatus = audioService ? await audioService.getStatus() : { available: false };
    if (ws.readyState !== 1) return;
    ws.send(
      JSON.stringify({
        type: 'hello',
        audioAvailable: Boolean(audioStatus.available),
        speedDial: SPEED_DIAL_SITES
      })
    );

    if (tabManager) {
      ws.send(JSON.stringify({ type: 'tabs', tabs: tabManager.listTabs() }));
      const latest = tabManager.getLatestFrame();
      if (latest) {
        ws.send(JSON.stringify({ type: 'frame', frame: latest }));
      }
    }
  });

  function broadcastWs(payload) {
    const serialized = JSON.stringify(payload);
    for (const client of wsClients) {
      if (client.readyState === 1 && client.bufferedAmount < 2 * 1024 * 1024) {
        client.send(serialized);
      }
    }
  }

  async function start(port = 0) {
    if (tabManager && typeof tabManager.onEvent === 'function') {
      unsubscribeTabEvents = tabManager.onEvent((evt) => {
        broadcastWs(evt);
      });
    }

    if (idleMinutes && idleMinutes > 0 && typeof onSleepRequested === 'function') {
      const idleMs = idleMinutes * 60 * 1000;
      const checkInterval = Math.min(15000, Math.max(50, Math.floor(idleMs / 2)));
      idleTimer = setInterval(() => {
        if (!idleSleepTriggeredForCycle && Date.now() - lastActivityAt >= idleMs) {
          idleSleepTriggeredForCycle = true;
          Promise.resolve(onSleepRequested('idle')).catch(() => {});
        }
      }, checkInterval);
      if (typeof idleTimer.unref === 'function') {
        idleTimer.unref();
      }
    }

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', resolve);
    });
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : port;
  }

  async function stop() {
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    if (unsubscribeTabEvents) {
      unsubscribeTabEvents();
      unsubscribeTabEvents = null;
    }
    for (const client of wsClients) {
      try {
        client.close();
      } catch (_e) {}
    }
    wsClients.clear();
    if (audioService) audioService.stopAll();
    if (videoService) videoService.cleanupAll();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    start,
    stop,
    getLastActivityAt: () => lastActivityAt
  };
}

module.exports = {
  extractClientIp,
  createHybridServer
};
