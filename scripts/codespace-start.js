'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execSync } = require('node:child_process');
const { createGitHubProvisioner } = require('../src/setup/github-provisioner.js');

function parseCloudflaredUrl(logLine) {
  const str = String(logLine || '');
  const match = str.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/i);
  if (!match) return null;
  const host = match[1].toLowerCase();
  if (host === 'api.trycloudflare.com') return null;
  return 'https://' + host;
}

function buildPulseAudioCommands(uid = typeof process.getuid === 'function' ? process.getuid() : 1000) {
  if (uid === 0) {
    return [
      'rm -rf /var/run/pulse /tmp/pulse-* && pulseaudio -D --system --disallow-exit --exit-idle-time=-1',
      'pactl list short sinks | grep -q virtual_speaker || pactl load-module module-null-sink sink_name=virtual_speaker sink_properties=device.description=VirtualSpeaker',
      'pactl set-default-sink virtual_speaker'
    ];
  }
  return [
    'pulseaudio --check || pulseaudio -D --exit-idle-time=-1',
    'pactl list short sinks | grep -q virtual_speaker || pactl load-module module-null-sink sink_name=virtual_speaker sink_properties=device.description=VirtualSpeaker',
    'pactl set-default-sink virtual_speaker'
  ];
}

function loadCodespaceSharedEnv(sharedDir = '/workspaces/.codespaces/shared', targetEnv = process.env) {
  if (!fs.existsSync(sharedDir)) return targetEnv;

  const envJsonPath = path.join(sharedDir, 'environment-variables.json');
  if (fs.existsSync(envJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(envJsonPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (!targetEnv[k] && typeof v === 'string') {
            targetEnv[k] = v;
          }
        }
      }
    } catch (_e) {}
  }

  const userSecretsJsonPath = path.join(sharedDir, 'user-secrets-envs.json');
  if (fs.existsSync(userSecretsJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(userSecretsJsonPath, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const name = item && (item.Name || item.name);
          const val = item && (item.Value || item.value);
          if (name && typeof val === 'string' && !targetEnv[name]) {
            targetEnv[name] = val;
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (!targetEnv[k] && typeof v === 'string') {
            targetEnv[k] = v;
          }
        }
      }
    } catch (_e) {}
  }

  const dotEnvPath = path.join(sharedDir, '.env');
  if (fs.existsSync(dotEnvPath)) {
    try {
      const lines = fs.readFileSync(dotEnvPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const idx = line.indexOf('=');
        if (idx > 0 && !line.trim().startsWith('#')) {
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
          if (k && v && !targetEnv[k]) {
            targetEnv[k] = v;
          }
        }
      }
    } catch (_e) {}
  }

  const secretsPath = path.join(sharedDir, '.env-secrets');
  if (fs.existsSync(secretsPath)) {
    try {
      const lines = fs.readFileSync(secretsPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const idx = line.indexOf('=');
        if (idx > 0 && !line.trim().startsWith('#')) {
          const k = line.slice(0, idx).trim();
          const rawVal = line.slice(idx + 1).trim();
          if (k && rawVal && !targetEnv[k]) {
            try {
              const decoded = Buffer.from(rawVal, 'base64').toString('utf8');
              if (Buffer.from(decoded, 'utf8').toString('base64') === rawVal.replace(/\s+/g, '')) {
                targetEnv[k] = decoded;
              } else {
                targetEnv[k] = rawVal;
              }
            } catch (_e) {
              targetEnv[k] = rawVal;
            }
          }
        }
      }
    } catch (_e) {}
  }

  return targetEnv;
}

function trySetupPulseAudio() {
  if (process.platform !== 'linux') return;
  try {
    const runtimeDir = process.env.XDG_RUNTIME_DIR || '/tmp/pulse-runtime';
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    process.env.XDG_RUNTIME_DIR = runtimeDir;
    const cmds = buildPulseAudioCommands();
    for (const cmd of cmds) {
      execSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    }
    console.log('[Audio] PulseAudio virtual_speaker đã sẵn sàng.');
  } catch (err) {
    const stderr = err && err.stderr ? err.stderr.toString('utf8').trim() : err.message;
    console.warn('[Audio] Không khởi tạo được PulseAudio ảo:', stderr);
  }
}

function resolvePersistentProfileDir() {
  if (process.env.BROWSER_DATA_DIR) return process.env.BROWSER_DATA_DIR;
  const ghRepoFull = process.env.GITHUB_REPOSITORY || '';
  const repoSlug = ghRepoFull.includes('/') ? ghRepoFull.split('/')[1] : '';
  if (repoSlug && fs.existsSync(`/workspaces/${repoSlug}`)) {
    const wsProfile = `/workspaces/${repoSlug}/.browser-profile`;
    try {
      fs.mkdirSync(wsProfile, { recursive: true });
      return wsProfile;
    } catch (_e) {}
  }
  return path.join(process.cwd(), '.browser-profile');
}

async function runCodespaceSupervisor() {
  for (let waitSec = 0; waitSec < 60; waitSec++) {
    loadCodespaceSharedEnv('/workspaces/.codespaces/shared', process.env);
    if (process.env.APP_PASSWORD) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  const port = Number(process.env.PORT || 3000);
  const appPassword = process.env.APP_PASSWORD || '';
  const ghToken = process.env.CODESPACE_CONTROL_TOKEN || process.env.GITHUB_TOKEN || '';
  const ghRepoFull = process.env.GITHUB_REPOSITORY || ''; // owner/repo
  const codespaceName = process.env.CODESPACE_NAME || '';
  const directUrl = codespaceName ? `https://${codespaceName}-${port}.app.github.dev` : '';

  if (!appPassword) {
    console.error('[Codespace] Thiếu biến môi trường bí mật APP_PASSWORD sau 60s chờ!');
    process.exit(1);
  }

  trySetupPulseAudio();

  const persistentProfileDir = resolvePersistentProfileDir();

  console.log('[Codespace] Đang khởi chạy máy chủ iPad 4 Cloud Chrome Hybrid...');
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      BROWSER_DATA_DIR: persistentProfileDir
    },
    stdio: 'inherit'
  });

  const provisioner = createGitHubProvisioner();
  let publishedUrl = '';
  let publishingInFlight = false;
  let retryPublishTimer = null;
  let cfProc = null;
  let shuttingDown = false;

  async function maybePublish(tunnelUrl) {
    if (!tunnelUrl || tunnelUrl === publishedUrl || publishingInFlight) return;
    console.log(`[Tunnel] Đường hầm TLS 1.2 đã mở: ${tunnelUrl}`);

    if (!ghToken || !ghRepoFull.includes('/')) {
      publishedUrl = tunnelUrl;
      return;
    }

    publishingInFlight = true;
    const [owner, repo] = ghRepoFull.split('/');
    try {
      await provisioner.publishTunnelStatus({
        githubToken: ghToken,
        owner,
        repo,
        branch: 'gh-pages',
        appPassword,
        tunnelUrl,
        directUrl
      });
      publishedUrl = tunnelUrl;
      console.log('[Tunnel] Đã cập nhật địa chỉ đường hầm mã hóa AES-256 lên GitHub Pages!');
    } catch (err) {
      console.error('[Tunnel] Lỗi cập nhật tunnel-status.enc.json (sẽ thử lại sau 5s):', err.message);
      if (retryPublishTimer) clearTimeout(retryPublishTimer);
      retryPublishTimer = setTimeout(() => {
        maybePublish(tunnelUrl);
      }, 5000);
    } finally {
      publishingInFlight = false;
    }
  }

  function startCloudflared() {
    if (shuttingDown) return;
    console.log('[Tunnel] Đang khởi tạo cloudflared Quick Tunnel...');
    cfProc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const onChunk = (buf) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const found = parseCloudflaredUrl(line);
        if (found) {
          maybePublish(found);
        }
      }
    };

    cfProc.stdout.on('data', onChunk);
    cfProc.stderr.on('data', onChunk);
    cfProc.on('exit', (code) => {
      if (shuttingDown) return;
      console.warn(`[Tunnel] cloudflared đã thoát (${code}), tự khởi động lại sau 4 giây...`);
      setTimeout(startCloudflared, 4000);
    });
    cfProc.on('error', (err) => {
      console.error('[Tunnel] Không tìm thấy cloudflared:', err.message);
    });
  }

  startCloudflared();

  function terminateAll(exitCode = 0) {
    shuttingDown = true;
    if (retryPublishTimer) clearTimeout(retryPublishTimer);
    if (cfProc) {
      try { cfProc.kill('SIGTERM'); } catch (_e) {}
    }
    if (serverProc) {
      try { serverProc.kill('SIGTERM'); } catch (_e) {}
    }
    process.exit(exitCode);
  }

  process.on('SIGINT', () => terminateAll(0));
  process.on('SIGTERM', () => terminateAll(0));

  serverProc.on('exit', (code) => {
    terminateAll(code || 0);
  });
}

if (require.main === module) {
  runCodespaceSupervisor().catch((err) => {
    console.error('[Codespace Fatal]', err);
    process.exit(1);
  });
}

module.exports = {
  parseCloudflaredUrl,
  buildPulseAudioCommands,
  loadCodespaceSharedEnv,
  runCodespaceSupervisor
};
