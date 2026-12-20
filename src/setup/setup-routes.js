'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

function filterRealLanIps(nets) {
  const virtualNameRegex = /vmware|vmnet|virtualbox|vbox|vethernet|hyper-v|wsl|docker|loopback|bluetooth|npcap|tap-|tun-/i;
  const primary = [];
  const fallback = [];

  for (const [ifaceName, list] of Object.entries(nets || {})) {
    if (!Array.isArray(list)) continue;
    const isVirtual = virtualNameRegex.test(ifaceName);
    for (const item of list) {
      if ((item.family === 'IPv4' || item.family === 4) && !item.internal && item.address) {
        if (item.address.startsWith('169.254.')) continue;
        if (isVirtual) {
          fallback.push(item.address);
        } else {
          primary.push(item.address);
        }
      }
    }
  }
  if (primary.length > 0) return primary;
  if (fallback.length > 0) return fallback;
  return ['127.0.0.1'];
}

function defaultDetectLanIps() {
  return filterRealLanIps(os.networkInterfaces());
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > 128 * 1024) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (_e) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createSetupRouter({
  provisioner,
  port = 3000,
  lanIpsFn = defaultDetectLanIps,
  setupHtmlPath = path.join(__dirname, '..', '..', 'public', 'setup.html')
}) {
  return async function handleSetupRoute(req, res, parsedUrl) {
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/setup') {
      const html = fs.readFileSync(setupHtmlPath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length,
        'Cache-Control': 'no-store'
      });
      res.end(html);
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/setup/info') {
      const hostHeader = req.headers.host || `localhost:${port}`;
      const actualPort = hostHeader.includes(':') ? hostHeader.split(':')[1] : String(port);
      const ips = lanIpsFn();
      const caPageUrls = ips.map((ip) => `http://${ip}:${actualPort}/ca`);
      const certUrls = ips.map((ip) => `http://${ip}:${actualPort}/certs.mobileconfig`);
      const localAppUrls = ips.map((ip) => `http://${ip}:${actualPort}/`);
      const payload = Buffer.from(JSON.stringify({ ok: true, ips, caPageUrls, certUrls, localAppUrls }), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length
      });
      res.end(payload);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/setup/deploy') {
      try {
        const body = await readJson(req);
        const logs = [];
        const result = await provisioner.deployAll({
          githubToken: body.githubToken,
          appPassword: body.appPassword,
          repoName: body.repoName || 'ipad4-cloud-browser',
          onProgress: (msg) => logs.push(msg)
        });
        const out = Buffer.from(JSON.stringify({ ok: true, ...result, logs }), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': out.length
        });
        res.end(out);
      } catch (err) {
        const out = Buffer.from(JSON.stringify({ ok: false, error: err.message || 'DEPLOY_FAILED' }), 'utf8');
        res.writeHead(400, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': out.length
        });
        res.end(out);
      }
      return true;
    }

    return false;
  };
}

module.exports = {
  filterRealLanIps,
  defaultDetectLanIps,
  createSetupRouter
};
