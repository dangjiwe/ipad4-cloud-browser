'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');
const { createTabManager } = require('./browser/tab-manager.js');
const { createVideoService } = require('./media/video-service.js');
const { createAudioService } = require('./media/audio-service.js');
const { createHybridServer } = require('./server.js');

async function main() {
  const args = process.argv.slice(2);
  const setupMode = args.includes('--setup');
  const port = Number(process.env.PORT || 3000);
  const password = process.env.APP_PASSWORD || (setupMode ? 'ipad4-local-setup' : '');

  if (!password || (!setupMode && process.env.CODESPACES === 'true' && password.length < 8)) {
    console.error('[ERROR] APP_PASSWORD (tối thiểu 8 ký tự trên Cloud) là bắt buộc.');
    process.exit(1);
  }

  let setupRouter = null;
  if (setupMode) {
    const { createSetupRouter } = require('./setup/setup-routes.js');
    const { createGitHubProvisioner } = require('./setup/github-provisioner.js');
    const provisioner = createGitHubProvisioner({ projectRoot: path.join(__dirname, '..') });
    setupRouter = createSetupRouter({ provisioner, port });
  }

  let tabManager = null;
  if (!setupMode) {
    const userDataDir = process.env.BROWSER_DATA_DIR || path.join(process.cwd(), '.browser-profile');
    tabManager = createTabManager({ userDataDir, maxTabs: 4 });
    await tabManager.init(process.env.INITIAL_URL || 'https://www.google.com');
  }

  const videoService = createVideoService();
  const audioService = createAudioService();

  const hybrid = createHybridServer({
    password,
    tabManager,
    videoService,
    audioService,
    idleMinutes: Number(process.env.IDLE_MINUTES || 20),
    setupRouter,
    onSleepRequested: async (reason) => {
      console.log(`[Sleep] Yêu cầu tạm nghỉ máy chủ (${reason})...`);
      const stopToken = process.env.CODESPACE_CONTROL_TOKEN || process.env.GITHUB_TOKEN;
      if (process.env.CODESPACE_NAME && stopToken) {
        try {
          const stopRes = await fetch(
            `https://api.github.com/user/codespaces/${encodeURIComponent(process.env.CODESPACE_NAME)}/stop`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${stopToken}`,
                Accept: 'application/vnd.github+json',
                'User-Agent': 'ipad4-cloud-browser'
              }
            }
          );
          if (stopRes.ok) {
            return;
          }
          console.warn(`[Sleep] GitHub API stop trả về HTTP ${stopRes.status}`);
        } catch (err) {
          console.warn('[Sleep] Lỗi gọi GitHub API stop:', err.message);
        }
      }
      execFile('gh', ['codespace', 'stop'], { timeout: 10000 }, (err) => {
        if (err) {
          console.warn('[Sleep] Không chạy được gh codespace stop:', err.message);
        }
      });
    }
  });

  const boundPort = await hybrid.start(port);
  if (setupMode) {
    console.log(`\n========================================================`);
    console.log(` Trình Cài Đặt iPad 4 Cloud Chrome đang chạy tại:`);
    console.log(` -> Mở trên máy tính Windows: http://localhost:${boundPort}/setup`);
    console.log(`========================================================\n`);
  } else {
    console.log(`[iPad4 Cloud Chrome Hybrid] Đang lắng nghe tại cổng ${boundPort}`);
  }

  const shutdown = async () => {
    await hybrid.stop();
    if (tabManager) await tabManager.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[Fatal]', err);
    process.exit(1);
  });
}

module.exports = { main };
