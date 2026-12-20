'use strict';

const path = require('node:path');
const fs = require('node:fs');

const QUALITY_PRESETS = {
  fast: { width: 800, height: 600, quality: 55, scale: 1 },
  balanced: { width: 1024, height: 768, quality: 72, scale: 1 },
  sharp: { width: 1366, height: 1024, quality: 82, scale: 1.33 }
};

const SPEED_DIAL_SITES = [
  { id: 'gemini', name: 'Gemini AI', url: 'https://gemini.google.com' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com' },
  { id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com' },
  { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com' },
  { id: 'google', name: 'Google', url: 'https://www.google.com' },
  { id: 'vnexpress', name: 'VnExpress', url: 'https://vnexpress.net' }
];

const MODERN_WIN10_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function normalizeTargetUrl(inputUrlOrQuery) {
  const raw = String(inputUrlOrQuery || '').trim();
  if (!raw) {
    return 'https://www.google.com';
  }
  if (raw === 'about:blank') {
    return 'about:blank';
  }

  const schemeMatch = raw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      throw new Error('UNSAFE_URL_SCHEME');
    }
    return raw;
  }

  if (!/\s/.test(raw) && /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(:\d+)?(\/.*)?$/.test(raw)) {
    return 'https://' + raw;
  }

  return 'https://www.google.com/search?q=' + encodeURIComponent(raw);
}

function clamp01(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function computeViewport(presetName, orientation) {
  const preset = QUALITY_PRESETS[presetName] || QUALITY_PRESETS.balanced;
  const isPortrait = orientation === 'portrait';
  return {
    width: isPortrait ? preset.height : preset.width,
    height: isPortrait ? preset.width : preset.height,
    quality: preset.quality,
    scale: preset.scale
  };
}

function createTabManager({
  userDataDir = path.join(process.cwd(), '.browser-profile'),
  maxTabs = 4,
  maxInFlightFrames = 2,
  contextFactory
} = {}) {
  let context = null;
  let tabCounter = 0;
  let internalNewPageDepth = 0;
  const internalPages = new WeakSet();
  const tabs = new Map(); // id -> { id, page, cdp, title }
  let activeTabId = null;
  let currentPreset = 'balanced';
  let currentOrientation = 'landscape';
  let currentZoom = 1;

  let latestFrame = null;
  let frameSeq = 0;
  let inFlightCount = 0;
  let lastPushedSeq = 0;
  const listeners = new Set();

  function emit(event) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (_err) {
        // Ignore listener error
      }
    }
  }

  function resolveChromiumExecutable(chromium) {
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
      return process.env.CHROME_PATH;
    }
    try {
      const bundled = chromium.executablePath();
      if (bundled && fs.existsSync(bundled)) {
        return bundled;
      }
    } catch (_e) {}

    const systemCandidates = [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome'
    ];
    for (const candidate of systemCandidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  async function defaultContextFactory(vp) {
    const { chromium } = require('playwright');
    fs.mkdirSync(userDataDir, { recursive: true });
    const executablePath = resolveChromiumExecutable(chromium);
    return chromium.launchPersistentContext(userDataDir, {
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.scale,
      userAgent: MODERN_WIN10_UA,
      ignoreHTTPSErrors: false,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding'
      ]
    });
  }

  function listTabs() {
    const out = [];
    for (const entry of tabs.values()) {
      out.push({
        id: entry.id,
        url: entry.page.url(),
        title: entry.title || entry.page.url() || 'Tab mới',
        active: entry.id === activeTabId
      });
    }
    return out;
  }

  async function refreshTabTitlesAndBroadcast() {
    for (const entry of tabs.values()) {
      if (!entry.page.isClosed()) {
        try {
          entry.title = (await entry.page.title()) || entry.page.url();
        } catch (_err) {
          // Ignore transient navigation title read errors
        }
      }
    }
    emit({ type: 'tabs', tabs: listTabs() });
  }

  async function startScreencastForEntry(entry) {
    if (!entry || !entry.cdp) return;
    const vp = computeViewport(currentPreset, currentOrientation);
    try {
      await entry.cdp.send('Page.stopScreencast');
    } catch (_err) {
      // Ignore if not running
    }
    inFlightCount = 0;
    await entry.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: vp.quality,
      maxWidth: vp.width,
      maxHeight: vp.height,
      everyNthFrame: 1
    });
  }

  async function attachTab(page, initialUrl) {
    const id = 'tab-' + ++tabCounter;
    const vp = computeViewport(currentPreset, currentOrientation);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const cdp = await context.newCDPSession(page);

    const entry = {
      id,
      page,
      cdp,
      title: 'Tab mới'
    };

    cdp.on('Page.screencastFrame', (payload) => {
      cdp.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
      if (entry.id !== activeTabId) {
        return;
      }
      const seq = ++frameSeq;
      const meta = payload.metadata || {};
      latestFrame = {
        dataBase64: payload.data,
        width: meta.deviceWidth || vp.width,
        height: meta.deviceHeight || vp.height,
        seq
      };
      if (inFlightCount < maxInFlightFrames) {
        inFlightCount++;
        lastPushedSeq = seq;
        emit({ type: 'frame', frame: latestFrame });
      }
    });

    page.on('framenavigated', () => {
      refreshTabTitlesAndBroadcast().catch(() => {});
    });

    tabs.set(id, entry);
    activeTabId = id;

    if (initialUrl) {
      const target = normalizeTargetUrl(initialUrl);
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    }
    await startScreencastForEntry(entry);
    await refreshTabTitlesAndBroadcast();
    return entry;
  }

  function getActiveEntry() {
    if (!activeTabId || !tabs.has(activeTabId)) {
      throw new Error('NO_ACTIVE_TAB');
    }
    return tabs.get(activeTabId);
  }

  async function createInternalPage() {
    internalNewPageDepth++;
    try {
      const p = await context.newPage();
      if (p && typeof p === 'object') {
        internalPages.add(p);
      }
      return p;
    } finally {
      internalNewPageDepth--;
    }
  }

  async function init(initialUrl = 'https://www.google.com') {
    const vp = computeViewport(currentPreset, currentOrientation);
    const factory = contextFactory || defaultContextFactory;
    context = await factory(vp);

    const existing = context.pages();
    const firstPage = existing.length > 0 ? existing[0] : await createInternalPage();
    if (firstPage && typeof firstPage === 'object') {
      internalPages.add(firstPage);
    }
    await attachTab(firstPage, initialUrl);

    if (typeof context.on === 'function') {
      context.on('page', async (popupPage) => {
        if (internalNewPageDepth > 0 || (popupPage && internalPages.has(popupPage))) {
          return;
        }
        const alreadyTracked = [...tabs.values()].some((t) => t.page === popupPage);
        if (alreadyTracked) return;
        if (tabs.size >= maxTabs) {
          const popupUrl = popupPage.url();
          await popupPage.close().catch(() => {});
          if (popupUrl && popupUrl !== 'about:blank') {
            await navigate(popupUrl).catch(() => {});
          }
          return;
        }
        await attachTab(popupPage, null).catch(() => {});
      });
    }

    return listTabs();
  }

  async function createTab(url = 'https://www.google.com') {
    if (tabs.size >= maxTabs) {
      throw new Error('MAX_TABS_REACHED');
    }
    const prev = activeTabId ? tabs.get(activeTabId) : null;
    if (prev && prev.cdp) {
      await prev.cdp.send('Page.stopScreencast').catch(() => {});
    }
    const page = await createInternalPage();
    const entry = await attachTab(page, url);
    return { id: entry.id, url: entry.page.url(), title: entry.title, active: true };
  }

  async function switchTab(tabId) {
    if (!tabs.has(tabId)) {
      throw new Error('TAB_NOT_FOUND');
    }
    if (activeTabId === tabId) return listTabs();
    const prev = activeTabId ? tabs.get(activeTabId) : null;
    if (prev && prev.cdp) {
      await prev.cdp.send('Page.stopScreencast').catch(() => {});
    }
    activeTabId = tabId;
    const next = tabs.get(tabId);
    const vp = computeViewport(currentPreset, currentOrientation);
    await next.page.setViewportSize({ width: vp.width, height: vp.height });
    await next.page.bringToFront().catch(() => {});
    await startScreencastForEntry(next);
    await refreshTabTitlesAndBroadcast();
    return listTabs();
  }

  async function closeTab(tabId) {
    const entry = tabs.get(tabId);
    if (!entry) return listTabs();

    tabs.delete(tabId);
    await entry.cdp.detach().catch(() => {});
    await entry.page.close().catch(() => {});

    if (tabs.size === 0) {
      activeTabId = null;
      const freshPage = await createInternalPage();
      await attachTab(freshPage, 'https://www.google.com');
      return listTabs();
    }

    if (activeTabId === tabId) {
      const remainingIds = [...tabs.keys()];
      const nextId = remainingIds[remainingIds.length - 1];
      activeTabId = null;
      await switchTab(nextId);
    } else {
      await refreshTabTitlesAndBroadcast();
    }
    return listTabs();
  }

  async function navigate(inputUrlOrQuery) {
    const entry = getActiveEntry();
    const url = normalizeTargetUrl(inputUrlOrQuery);
    await entry.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await refreshTabTitlesAndBroadcast();
    return { url: entry.page.url(), title: entry.title };
  }

  async function goBack() {
    const entry = getActiveEntry();
    await entry.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await refreshTabTitlesAndBroadcast();
  }

  async function goForward() {
    const entry = getActiveEntry();
    await entry.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await refreshTabTitlesAndBroadcast();
  }

  async function reload() {
    const entry = getActiveEntry();
    await entry.page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await refreshTabTitlesAndBroadcast();
  }

  async function setQualityPreset(presetName, orientation = currentOrientation) {
    if (QUALITY_PRESETS[presetName]) {
      currentPreset = presetName;
    }
    if (orientation === 'portrait' || orientation === 'landscape') {
      currentOrientation = orientation;
    }
    const entry = getActiveEntry();
    const vp = computeViewport(currentPreset, currentOrientation);
    await entry.page.setViewportSize({ width: vp.width, height: vp.height });
    await startScreencastForEntry(entry);
    return vp;
  }

  async function setZoom(factor) {
    const num = Number(factor);
    if (!Number.isFinite(num)) return currentZoom;
    currentZoom = Math.min(2.0, Math.max(0.5, num));
    const entry = getActiveEntry();
    await entry.page
      .evaluate((z) => {
        if (document && document.documentElement) {
          document.documentElement.style.zoom = String(z);
        }
        return z;
      }, currentZoom)
      .catch(() => {});
    return currentZoom;
  }

  async function handleTap(normX, normY) {
    const entry = getActiveEntry();
    const vp = entry.page.viewportSize() || computeViewport(currentPreset, currentOrientation);
    const x = Math.round(clamp01(normX) * vp.width);
    const y = Math.round(clamp01(normY) * vp.height);

    await entry.page.mouse.click(x, y, { button: 'left' });

    const hit = await entry.page
      .evaluate(
        (coords) => {
          const el = document.elementFromPoint(coords.x, coords.y) || document.activeElement;
          if (!el) return { editable: false, tagName: '', inputType: '' };
          const tag = (el.tagName || '').toUpperCase();
          const type = (el.getAttribute && (el.getAttribute('type') || '')).toLowerCase();
          const nonTextInputs = ['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'image', 'range', 'color'];
          const isInputText = tag === 'INPUT' && nonTextInputs.indexOf(type) === -1;
          const isTextarea = tag === 'TEXTAREA';
          const isContentEditable = Boolean(el.isContentEditable);
          return {
            editable: isInputText || isTextarea || isContentEditable,
            tagName: tag,
            inputType: type
          };
        },
        { x, y }
      )
      .catch(() => ({ editable: false, tagName: '', inputType: '' }));

    const result = hit || { editable: false, tagName: '', inputType: '' };
    if (result.editable) {
      emit({ type: 'editable', editable: true, tagName: result.tagName, inputType: result.inputType });
    }
    return result;
  }

  async function handleRightClick(normX, normY) {
    const entry = getActiveEntry();
    const vp = entry.page.viewportSize() || computeViewport(currentPreset, currentOrientation);
    const x = Math.round(clamp01(normX) * vp.width);
    const y = Math.round(clamp01(normY) * vp.height);
    await entry.page.mouse.click(x, y, { button: 'right' });
  }

  async function handleWheel(deltaX, deltaY) {
    const entry = getActiveEntry();
    const dx = Math.max(-2000, Math.min(2000, Number(deltaX) || 0));
    const dy = Math.max(-2000, Math.min(2000, Number(deltaY) || 0));
    await entry.page.mouse.wheel(dx, dy);
  }

  async function insertText(text) {
    const entry = getActiveEntry();
    const str = String(text || '');
    if (!str) return;
    await entry.cdp.send('Input.insertText', { text: str });
  }

  async function pressKey(key) {
    const entry = getActiveEntry();
    const allowedMap = {
      Enter: 'Enter',
      Backspace: 'Backspace',
      Tab: 'Tab',
      Escape: 'Escape',
      ArrowUp: 'ArrowUp',
      ArrowDown: 'ArrowDown',
      ArrowLeft: 'ArrowLeft',
      ArrowRight: 'ArrowRight',
      SelectAll: 'Control+A',
      Delete: 'Delete'
    };
    const mapped = allowedMap[key];
    if (!mapped) return;
    await entry.page.keyboard.press(mapped);
  }

  function getLatestFrame() {
    return latestFrame;
  }

  function ackClientFrame(seq) {
    const ackNum = Number(seq);
    if (!Number.isFinite(ackNum)) {
      inFlightCount = 0;
    } else {
      const remaining = Math.max(0, lastPushedSeq - ackNum);
      inFlightCount = Math.min(inFlightCount, remaining);
    }
    if (latestFrame && latestFrame.seq > lastPushedSeq && inFlightCount < maxInFlightFrames) {
      inFlightCount++;
      lastPushedSeq = latestFrame.seq;
      emit({ type: 'frame', frame: latestFrame });
    }
  }

  async function exportNetscapeCookies() {
    if (!context) return '# Netscape HTTP Cookie File\n';
    const cookies = await context.cookies();
    const lines = ['# Netscape HTTP Cookie File', '# Generated by iPad 4 Cloud Chrome Hybrid', ''];
    for (const c of cookies) {
      const domain = String(c.domain || '');
      if (!domain) continue;
      const includeSubdomains = domain.startsWith('.') ? 'TRUE' : 'FALSE';
      const cookiePath = c.path || '/';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expires = c.expires && c.expires > 0 ? Math.floor(c.expires) : 0;
      const name = String(c.name || '').replace(/[\r\n\t]/g, '');
      const value = String(c.value || '').replace(/[\r\n\t]/g, '');
      lines.push([domain, includeSubdomains, cookiePath, secure, expires, name, value].join('\t'));
    }
    return lines.join('\n') + '\n';
  }

  async function getActivePageVideoContext() {
    const entry = getActiveEntry();
    const pageUrl = entry.page.url();
    const domInfo = await entry.page
      .evaluate(() => {
        const videos = Array.prototype.slice.call(document.querySelectorAll('video'));
        let bestSrc = null;
        for (let i = 0; i < videos.length; i++) {
          const src = videos[i].currentSrc || videos[i].src || '';
          if (/^https?:\/\//i.test(src)) {
            bestSrc = src;
            break;
          }
        }
        return {
          domVideoSrc: bestSrc,
          title: document.title || ''
        };
      })
      .catch(() => ({ domVideoSrc: null, title: entry.title || '' }));

    return {
      pageUrl,
      domVideoSrc: domInfo && /^https?:\/\//i.test(domInfo.domVideoSrc || '') ? domInfo.domVideoSrc : null,
      title: (domInfo && domInfo.title) || entry.title || pageUrl
    };
  }

  async function pauseTabVideos() {
    const entry = getActiveEntry();
    const count = await entry.page
      .evaluate(() => {
        const videos = document.querySelectorAll('video, audio');
        let paused = 0;
        for (let i = 0; i < videos.length; i++) {
          try {
            if (!videos[i].paused) {
              videos[i].pause();
              paused++;
            }
          } catch (_e) {}
        }
        return paused;
      })
      .catch(() => 0);
    return Number(count) || 0;
  }

  function onEvent(fn) {
    listeners.add(fn);
    inFlightCount = 0;
    return () => listeners.delete(fn);
  }

  async function close() {
    tabs.clear();
    activeTabId = null;
    if (context) {
      await context.close().catch(() => {});
      context = null;
    }
  }

  return {
    init,
    listTabs,
    createTab,
    switchTab,
    closeTab,
    navigate,
    goBack,
    goForward,
    reload,
    setQualityPreset,
    setZoom,
    handleTap,
    handleRightClick,
    handleWheel,
    insertText,
    pressKey,
    getLatestFrame,
    ackClientFrame,
    exportNetscapeCookies,
    getActivePageVideoContext,
    pauseTabVideos,
    onEvent,
    close
  };
}

module.exports = {
  QUALITY_PRESETS,
  SPEED_DIAL_SITES,
  normalizeTargetUrl,
  createTabManager
};
