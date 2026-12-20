'use strict';

const fs = require('node:fs');
const path = require('node:path');
const sodium = require('libsodium-wrappers');
const { encryptLauncherPayload } = require('../crypto-auth.js');
const { generateMobileConfig } = require('../certs/mobileconfig.js');

const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  '.browser-profile',
  '.tmp',
  '.superpowers',
  '.worktrees',
  'tests',
  'docs'
]);

const EXCLUDED_FILES = new Set([
  'package-lock.json',
  'launcher-config.enc.json',
  'tunnel-status.enc.json',
  'setup-local.json'
]);

async function sealSecretForGitHub(secretValue, publicKeyBase64) {
  await sodium.ready;
  const msgBytes = sodium.from_string(String(secretValue));
  const keyBytes = sodium.from_base64(publicKeyBase64, sodium.base64_variants.ORIGINAL);
  const encryptedBytes = sodium.crypto_box_seal(msgBytes, keyBytes);
  return sodium.to_base64(encryptedBytes, sodium.base64_variants.ORIGINAL);
}

function collectWorkspaceFiles(rootDir, currentRel = '') {
  const fullDir = path.join(rootDir, currentRel);
  const entries = fs.readdirSync(fullDir, { withFileTypes: true });
  const results = [];

  for (const entry of entries) {
    if (entry.name.endsWith('.log')) continue;
    const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      results.push(...collectWorkspaceFiles(rootDir, relPath));
    } else if (entry.isFile()) {
      if (EXCLUDED_FILES.has(entry.name)) continue;
      results.push({
        relPath,
        contentBuf: fs.readFileSync(path.join(rootDir, relPath))
      });
    }
  }
  return results;
}

function createGitHubProvisioner({
  apiBase = 'https://api.github.com',
  fetchFn = fetch,
  projectRoot = path.join(__dirname, '..', '..'),
  cryptoIterations = 50000
} = {}) {
  const base = apiBase.replace(/\/+$/, '');

  async function ghRequest(token, method, apiPath, bodyObj = undefined) {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ipad4-cloud-browser-provisioner',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    let body;
    if (bodyObj !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(bodyObj);
    }
    const res = await fetchFn(`${base}${apiPath}`, { method, headers, body });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_e) {
      data = { raw: text };
    }
    return { status: res.status, ok: res.ok, data };
  }

  async function upsertRepoFile(token, owner, repo, branch, filePath, contentBuf, commitMessage) {
    const encodedPath = filePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const existing = await ghRequest(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
    );

    const payload = {
      message: commitMessage,
      content: Buffer.isBuffer(contentBuf)
        ? contentBuf.toString('base64')
        : Buffer.from(String(contentBuf), 'utf8').toString('base64'),
      branch
    };
    if (existing.status === 200 && existing.data && existing.data.sha) {
      payload.sha = existing.data.sha;
    }

    const putRes = await ghRequest(
      token,
      'PUT',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
      payload
    );
    if (!putRes.ok) {
      throw new Error(`GITHUB_UPLOAD_FAILED:${filePath}:${putRes.status}`);
    }
    return putRes.data;
  }

  async function ensureBranch(token, owner, repo, targetBranch, fromBranch = 'main') {
    const check = await ghRequest(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(targetBranch)}`
    );
    if (check.status === 200) return;

    const baseRef = await ghRequest(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(fromBranch)}`
    );
    if (!baseRef.ok || !baseRef.data || !baseRef.data.object) {
      throw new Error(`GITHUB_BRANCH_REF_FAILED:${baseRef.status}`);
    }

    const createRes = await ghRequest(
      token,
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      {
        ref: `refs/heads/${targetBranch}`,
        sha: baseRef.data.object.sha
      }
    );
    if (!createRes.ok && createRes.status !== 422) {
      throw new Error(`GITHUB_CREATE_BRANCH_FAILED:${createRes.status}`);
    }
  }

  async function deployAll({
    githubToken,
    appPassword,
    repoName = 'ipad4-cloud-browser',
    onProgress = () => {}
  }) {
    const token = String(githubToken || '').trim();
    const password = String(appPassword || '');
    const cleanRepo = String(repoName || 'ipad4-cloud-browser')
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '-');

    if (!token) {
      throw new Error('GITHUB_TOKEN_REQUIRED');
    }
    if (password.length < 12) {
      throw new Error('PASSWORD_TOO_SHORT');
    }

    onProgress('Đang xác thực tài khoản GitHub...');
    const userRes = await ghRequest(token, 'GET', '/user');
    if (!userRes.ok || !userRes.data || !userRes.data.login) {
      throw new Error('GITHUB_AUTH_FAILED');
    }
    const owner = userRes.data.login;

    onProgress(`Đang khởi tạo kho lưu trữ ${owner}/${cleanRepo}...`);
    let repoInfo = await ghRequest(token, 'GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}`);
    if (repoInfo.status === 404) {
      repoInfo = await ghRequest(token, 'POST', '/user/repos', {
        name: cleanRepo,
        private: false,
        auto_init: true,
        description: 'iPad 4 Cloud Chrome Hybrid Server & iOS 8.4.1 WebClip'
      });
    }
    if (!repoInfo.ok || !repoInfo.data) {
      throw new Error(`GITHUB_REPO_CREATE_FAILED:${repoInfo.status}`);
    }
    const repoId = repoInfo.data.id;
    const defaultBranch = repoInfo.data.default_branch || 'main';

    onProgress('Đang mã hóa khóa bí mật APP_PASSWORD cho GitHub Codespaces...');
    const pubKeyRes = await ghRequest(token, 'GET', '/user/codespaces/secrets/public-key');
    if (!pubKeyRes.ok || !pubKeyRes.data || !pubKeyRes.data.key) {
      throw new Error(`CODESPACES_SECRET_KEY_FAILED:${pubKeyRes.status}`);
    }
    const sealedPassword = await sealSecretForGitHub(password, pubKeyRes.data.key);
    const putSecretRes = await ghRequest(token, 'PUT', '/user/codespaces/secrets/APP_PASSWORD', {
      encrypted_value: sealedPassword,
      key_id: pubKeyRes.data.key_id,
      selected_repository_ids: repoId ? [repoId] : []
    });
    if (!putSecretRes.ok) {
      throw new Error(`CODESPACES_SECRET_SAVE_FAILED:${putSecretRes.status}`);
    }

    const sealedControlToken = await sealSecretForGitHub(token, pubKeyRes.data.key);
    await ghRequest(token, 'PUT', '/user/codespaces/secrets/CODESPACE_CONTROL_TOKEN', {
      encrypted_value: sealedControlToken,
      key_id: pubKeyRes.data.key_id,
      selected_repository_ids: repoId ? [repoId] : []
    });

    onProgress('Đang tải mã nguồn máy chủ Cloud Chrome lên GitHub...');
    const files = collectWorkspaceFiles(projectRoot);
    const refRes = await ghRequest(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/git/ref/heads/${encodeURIComponent(defaultBranch)}`
    );
    let batchUploaded = false;
    if (refRes.ok && refRes.data && refRes.data.object && refRes.data.object.sha) {
      const parentSha = refRes.data.object.sha;
      const treeItems = [];
      let blobsOk = true;
      for (const file of files) {
        const blobRes = await ghRequest(
          token,
          'POST',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/git/blobs`,
          {
            content: file.contentBuf.toString('base64'),
            encoding: 'base64'
          }
        );
        if (!blobRes.ok || !blobRes.data || !blobRes.data.sha) {
          blobsOk = false;
          break;
        }
        treeItems.push({
          path: file.relPath,
          mode: '100644',
          type: 'blob',
          sha: blobRes.data.sha
        });
      }
      if (blobsOk && treeItems.length === files.length) {
        const treeRes = await ghRequest(
          token,
          'POST',
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/git/trees`,
          { tree: treeItems }
        );
        if (treeRes.ok && treeRes.data && treeRes.data.sha) {
          const commitRes = await ghRequest(
            token,
            'POST',
            `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/git/commits`,
            {
              message: 'feat: deploy iPad 4 Cloud Chrome Hybrid suite',
              tree: treeRes.data.sha,
              parents: [parentSha]
            }
          );
          if (commitRes.ok && commitRes.data && commitRes.data.sha) {
            const updateRefRes = await ghRequest(
              token,
              'PATCH',
              `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/git/refs/heads/${encodeURIComponent(defaultBranch)}`,
              { sha: commitRes.data.sha, force: true }
            );
            if (updateRefRes.ok) {
              batchUploaded = true;
            }
          }
        }
      }
    }

    if (!batchUploaded) {
      for (const file of files) {
        await upsertRepoFile(
          token,
          owner,
          cleanRepo,
          defaultBranch,
          file.relPath,
          file.contentBuf,
          `chore: sync ${file.relPath}`
        );
      }
    }

    onProgress('Đang khởi tạo máy chủ GitHub Codespace 8GB RAM...');
    const listCs = await ghRequest(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/codespaces`
    );
    if (listCs.ok && listCs.data && Array.isArray(listCs.data.codespaces) && listCs.data.codespaces.length > 0) {
      onProgress('Đang dọn máy chủ Codespace cũ để cập nhật bản container mới nhất...');
      for (const oldCs of listCs.data.codespaces) {
        if (oldCs && oldCs.name) {
          await ghRequest(token, 'DELETE', `/user/codespaces/${encodeURIComponent(oldCs.name)}`);
        }
      }
    }

    let createCs = await ghRequest(
      token,
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/codespaces`,
      { ref: defaultBranch, machine: 'basicLinux32gb' }
    );
    if (!createCs.ok) {
      createCs = await ghRequest(
        token,
        'POST',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/codespaces`,
        { ref: defaultBranch }
      );
    }
    if (!createCs.ok || !createCs.data || !createCs.data.name) {
      throw new Error(`CODESPACE_CREATE_FAILED:${createCs.status}`);
    }
    const codespaceName = createCs.data.name;

    const directUrl = `https://${codespaceName}-3000.app.github.dev`;

    onProgress('Đang tạo trang khởi chạy toàn màn hình 24/7 trên GitHub Pages...');
    await ensureBranch(token, owner, cleanRepo, 'gh-pages', defaultBranch);

    const publicFiles = files.filter((f) => f.relPath.startsWith('public/') && f.relPath !== 'public/setup.html');
    for (const pf of publicFiles) {
      const ghPagesRel = pf.relPath.replace(/^public\//, '');
      await upsertRepoFile(
        token,
        owner,
        cleanRepo,
        'gh-pages',
        ghPagesRel,
        pf.contentBuf,
        `chore(pages): deploy ${ghPagesRel}`
      );
    }
    await upsertRepoFile(token, owner, cleanRepo, 'gh-pages', '.nojekyll', Buffer.from('', 'utf8'), 'chore: add .nojekyll');

    const mobileConfigXml = generateMobileConfig();
    await upsertRepoFile(
      token,
      owner,
      cleanRepo,
      'gh-pages',
      'certs.mobileconfig',
      Buffer.from(mobileConfigXml, 'utf8'),
      'chore(pages): publish iOS 8 Root CA mobileconfig bundle'
    );

    const encryptedLauncher = encryptLauncherPayload(
      {
        codespaceName,
        githubToken: token,
        owner,
        repo: cleanRepo,
        branch: 'gh-pages',
        directUrl
      },
      password,
      cryptoIterations
    );

    await upsertRepoFile(
      token,
      owner,
      cleanRepo,
      'gh-pages',
      'launcher-config.enc.json',
      Buffer.from(JSON.stringify(encryptedLauncher, null, 2), 'utf8'),
      'chore(pages): update AES-256 encrypted launcher config'
    );

    const pagesRes = await ghRequest(
      token,
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepo)}/pages`,
      {
        source: { branch: 'gh-pages', path: '/' }
      }
    );
    if (!pagesRes.ok && pagesRes.status !== 409) {
      throw new Error(`GITHUB_PAGES_ENABLE_FAILED:${pagesRes.status}`);
    }
    const pagesUrl =
      (pagesRes.data && pagesRes.data.html_url) || `https://${owner}.github.io/${cleanRepo}/`;

    onProgress('Hoàn tất triển khai Cloud!');
    return {
      owner,
      repo: cleanRepo,
      pagesUrl,
      codespaceName,
      directUrl
    };
  }

  async function publishTunnelStatus({
    githubToken,
    owner,
    repo,
    branch = 'gh-pages',
    appPassword,
    tunnelUrl,
    directUrl
  }) {
    const encryptedTunnel = encryptLauncherPayload(
      {
        tunnelUrl,
        directUrl: directUrl || '',
        updatedAt: Date.now()
      },
      appPassword,
      cryptoIterations
    );

    await upsertRepoFile(
      githubToken,
      owner,
      repo,
      branch,
      'tunnel-status.enc.json',
      Buffer.from(JSON.stringify(encryptedTunnel, null, 2), 'utf8'),
      'chore(tunnel): update encrypted active tunnel endpoint'
    );
  }

  return {
    deployAll,
    publishTunnelStatus
  };
}

module.exports = {
  sealSecretForGitHub,
  createGitHubProvisioner
};
