/* Strict ECMAScript 5 — iPad 4 Cloud Chrome Browser Client (iOS 8.4.1 Safari) */
(function (global) {
  'use strict';

  var reusableImage = null;
  var ws = null;
  var pollTimer = null;
  var wsWatchdog = null;
  var transportMode = 'disconnected';
  var serverOrigin = '';
  var sessionToken = '';
  var codespaceConfig = null;
  var lastFrameSeq = 0;
  var currentZoom = 1.0;
  var currentPreset = 'balanced';
  var lastSentOrientation = '';
  var lastSentPreset = '';
  var lastTabsSignature = '';
  var audioEnabled = false;
  var domBound = false;
  var videoModalGen = 0;
  var activeVideoId = '';

  var touchState = {
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
    longPressFired: false,
    longPressTimer: null,
    rect: null
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function setHidden(el, hidden) {
    if (!el) return;
    var cur = String(el.className || '');
    var cleaned = cur.replace(/(?:^|\s+)is-hidden(?=\s+|$)/g, '').replace(/^\s+|\s+$/g, '');
    el.className = hidden ? (cleaned ? cleaned + ' is-hidden' : 'is-hidden') : cleaned;
  }

  function setDrawerVisible(el, visible) {
    if (!el) return;
    setHidden(el, !visible);
    if (el.style) {
      el.style.display = visible ? 'block' : 'none';
    }
  }

  function trimSlash(url) {
    return String(url || '').replace(/\/+$/, '');
  }

  function handleSessionExpired() {
    disconnect();
    setHidden(byId('browser-workspace'), true);
    setHidden(byId('wakeup-screen'), false);
    var statusEl = byId('wakeup-status');
    if (statusEl) {
      statusEl.textContent = 'Phiên đăng nhập đã hết hạn hoặc máy chủ vừa khởi động lại — vui lòng bấm Kết nối lại.';
    }
  }

  function xhrJson(method, url, bodyObj, token, callback) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    function finish(err, data, status) {
      if (finished) return;
      finished = true;
      callback(err, data, status);
    }

    xhr.open(method, url, true);
    if (token) {
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    }
    if (bodyObj !== null && bodyObj !== undefined) {
      xhr.setRequestHeader('Content-Type', 'application/json');
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status === 0) {
        finish(new Error('NETWORK_ERROR'), null, 0);
        return;
      }
      var parsed = null;
      try {
        parsed = JSON.parse(xhr.responseText || '{}');
      } catch (_e) {
        parsed = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        finish(null, parsed, xhr.status);
      } else {
        var msg = (parsed && parsed.error) ? parsed.error : ('HTTP_' + xhr.status);
        finish(new Error(msg), parsed, xhr.status);
      }
    };
    xhr.onerror = function () {
      finish(new Error('NETWORK_ERROR'), null, 0);
    };
    if (bodyObj !== null && bodyObj !== undefined) {
      xhr.send(JSON.stringify(bodyObj));
    } else {
      xhr.send();
    }
  }

  function showToast(msg, autoHideMs) {
    var el = byId('connection-toast');
    if (!el) return;
    el.textContent = msg;
    setHidden(el, false);
    if (autoHideMs) {
      setTimeout(function () {
        setHidden(el, true);
      }, autoHideMs);
    }
  }

  function ensureReusableImage() {
    if (!reusableImage) {
      reusableImage = new Image();
      reusableImage.onload = function () {
        var canvas = byId('screen-canvas');
        if (!canvas) return;
        var ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(reusableImage, 0, 0, canvas.width, canvas.height);
      };
    }
    return reusableImage;
  }

  function renderFrame(frame) {
    if (!frame || !frame.dataBase64) return;
    if (frame.seq && frame.seq <= lastFrameSeq) return;
    if (frame.seq) lastFrameSeq = frame.seq;

    var canvas = byId('screen-canvas');
    if (canvas && frame.width && frame.height) {
      if (canvas.width !== frame.width || canvas.height !== frame.height) {
        canvas.width = frame.width;
        canvas.height = frame.height;
      }
    }

    var img = ensureReusableImage();
    img.src = 'data:image/jpeg;base64,' + frame.dataBase64;

    if (frame.seq && transportMode === 'ws') {
      sendCommand({ type: 'ack', seq: frame.seq });
    }
  }

  function updateTabsUi(tabs) {
    if (!tabs || !tabs.length) return;
    var sig = JSON.stringify(tabs);
    if (sig === lastTabsSignature) return;
    lastTabsSignature = sig;

    var countEl = byId('tab-count');
    if (countEl) countEl.textContent = String(tabs.length);

    var i, t;
    for (i = 0; i < tabs.length; i++) {
      t = tabs[i];
      if (t.active) {
        var urlInput = byId('url-input');
        if (urlInput && document.activeElement !== urlInput) {
          urlInput.value = t.url || '';
        }
      }
    }

    var listEl = byId('tabs-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    for (i = 0; i < tabs.length; i++) {
      (function (tabItem) {
        var row = document.createElement('div');
        row.className = 'tab-row' + (tabItem.active ? ' active-tab' : '');

        var label = document.createElement('div');
        label.className = 'tab-label';
        label.textContent = (tabItem.title || tabItem.url || 'Tab') + ' — ' + (tabItem.url || '');
        label.addEventListener('click', function () {
          sendCommand({ type: 'switchTab', tabId: tabItem.id });
          setHidden(byId('tabs-drawer'), true);
        });

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'small-btn';
        closeBtn.textContent = 'Đóng';
        closeBtn.addEventListener('click', function () {
          sendCommand({ type: 'closeTab', tabId: tabItem.id });
        });

        row.appendChild(label);
        row.appendChild(closeBtn);
        listEl.appendChild(row);
      })(tabs[i]);
    }
  }

  function handleEditableSignal(info) {
    if (info && info.editable) {
      setDrawerVisible(byId('vn-input-drawer'), true);
    }
  }

  function sendCommand(cmd, optCallback) {
    if (transportMode === 'ws' && ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(cmd));
        if (optCallback) optCallback(null, { ok: true });
        return;
      } catch (_e) {
        /* Fall through to XHR */
      }
    }
    if (!serverOrigin || !sessionToken) {
      if (optCallback) optCallback(new Error('NOT_CONNECTED'));
      return;
    }
    xhrJson('POST', serverOrigin + '/api/fallback/input', cmd, sessionToken, function (err, data, status) {
      if (status === 401) {
        handleSessionExpired();
        if (optCallback) optCallback(err, data);
        return;
      }
      if (!err && data) {
        if (data.tabs) updateTabsUi(data.tabs);
        if (data.result && data.result.editable) {
          handleEditableSignal(data.result);
        }
      }
      if (optCallback) optCallback(err, data);
    });
  }

  function detachWebSocket() {
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try { ws.close(); } catch (_e) {}
    ws = null;
  }

  function startXhrFallback(pollIntervalMs) {
    if (transportMode === 'xhr' || transportMode === 'disconnected') return;
    transportMode = 'xhr';
    if (wsWatchdog) {
      clearTimeout(wsWatchdog);
      wsWatchdog = null;
    }
    detachWebSocket();

    var ind = byId('transport-indicator');
    if (ind) ind.textContent = 'Kết nối: Chế độ HTTP Dự phòng ổn định (XHR)';
    showToast('Đã chuyển sang chế độ HTTP ổn định', 2000);

    var interval = pollIntervalMs || 180;
    var polling = false;
    pollTimer = setInterval(function () {
      if (polling || transportMode !== 'xhr') return;
      polling = true;
      xhrJson(
        'GET',
        serverOrigin + '/api/fallback/poll?since=' + lastFrameSeq,
        null,
        sessionToken,
        function (err, data, status) {
          polling = false;
          if (status === 401) {
            handleSessionExpired();
            return;
          }
          if (err || !data || !data.ok) return;
          if (data.tabs) updateTabsUi(data.tabs);
          if (data.frame) renderFrame(data.frame);
        }
      );
    }, interval);
  }

  function connectWebSocket(opts) {
    var wsUrl = serverOrigin.replace(/^http/i, 'ws') + '/ws?token=' + encodeURIComponent(sessionToken);
    var wsTimeoutMs = opts.wsTimeoutMs || 3500;
    var pollIntervalMs = opts.pollIntervalMs || 180;
    var opened = false;

    if (typeof WebSocket !== 'function') {
      startXhrFallback(pollIntervalMs);
      return;
    }

    wsWatchdog = setTimeout(function () {
      if (!opened) {
        startXhrFallback(pollIntervalMs);
      }
    }, wsTimeoutMs);

    try {
      ws = new WebSocket(wsUrl);
    } catch (_err) {
      startXhrFallback(pollIntervalMs);
      return;
    }

    ws.onopen = function () {
      if (transportMode === 'xhr' || transportMode === 'disconnected') {
        detachWebSocket();
        return;
      }
      opened = true;
      transportMode = 'ws';
      if (wsWatchdog) {
        clearTimeout(wsWatchdog);
        wsWatchdog = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      var ind = byId('transport-indicator');
      if (ind) ind.textContent = 'Kết nối: Luồng trực tiếp tốc độ cao (WebSocket)';
      showToast('Đã kết nối máy chủ Cloud Chrome!', 1800);
      syncOrientation(false);
    };

    ws.onmessage = function (evt) {
      var msg = null;
      try {
        msg = JSON.parse(evt.data);
      } catch (_e) {
        return;
      }
      if (!msg) return;
      if (msg.type === 'frame') {
        renderFrame(msg.frame);
      } else if (msg.type === 'tabs') {
        updateTabsUi(msg.tabs);
      } else if (msg.type === 'editable') {
        handleEditableSignal(msg);
      }
    };

    ws.onerror = function () {
      if (!opened) {
        startXhrFallback(pollIntervalMs);
      }
    };

    ws.onclose = function (evt) {
      if (evt && evt.code === 4401) {
        handleSessionExpired();
        return;
      }
      if (!opened && transportMode !== 'xhr' && transportMode !== 'disconnected') {
        startXhrFallback(pollIntervalMs);
      } else if (opened && transportMode === 'ws') {
        startXhrFallback(pollIntervalMs);
      }
    };
  }

  function isTextInputFocused() {
    var active = document.activeElement;
    if (!active || !active.tagName) return false;
    var tag = String(active.tagName).toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA';
  }

  function syncOrientation(isFromResize) {
    if (isFromResize && isTextInputFocused()) {
      return;
    }
    var w = global.innerWidth || 1024;
    var h = global.innerHeight || 768;
    var orient = h > w ? 'portrait' : 'landscape';
    if (isFromResize && orient === lastSentOrientation && currentPreset === lastSentPreset) {
      return;
    }
    lastSentOrientation = orient;
    lastSentPreset = currentPreset;
    sendCommand({ type: 'quality', preset: currentPreset, orientation: orient });
  }

  function normalizePoint(clientX, clientY, rect) {
    var r = rect || { left: 0, top: 0, width: 1024, height: 768 };
    var w = r.width || 1024;
    var h = r.height || 768;
    var nx = (clientX - r.left) / w;
    var ny = (clientY - r.top) / h;
    if (nx < 0) nx = 0;
    if (nx > 1) nx = 1;
    if (ny < 0) ny = 0;
    if (ny > 1) ny = 1;
    return { x: nx, y: ny };
  }

  function handleTouchStart(clientX, clientY, rect) {
    if (touchState.longPressTimer) {
      clearTimeout(touchState.longPressTimer);
    }
    touchState.active = true;
    touchState.startX = clientX;
    touchState.startY = clientY;
    touchState.lastX = clientX;
    touchState.lastY = clientY;
    touchState.moved = false;
    touchState.longPressFired = false;
    touchState.rect = rect;

    touchState.longPressTimer = setTimeout(function () {
      if (touchState.active && !touchState.moved) {
        touchState.longPressFired = true;
        var pt = normalizePoint(touchState.startX, touchState.startY, touchState.rect);
        sendCommand({ type: 'rightClick', x: pt.x, y: pt.y });
        showToast('Đã nhấn chuột phải', 1000);
      }
    }, 550);
  }

  function handleTouchMove(clientX, clientY, rect) {
    if (!touchState.active) return;
    if (rect) touchState.rect = rect;
    var totalDx = clientX - touchState.startX;
    var totalDy = clientY - touchState.startY;
    if (!touchState.moved && (Math.abs(totalDx) > 12 || Math.abs(totalDy) > 12)) {
      touchState.moved = true;
      if (touchState.longPressTimer) {
        clearTimeout(touchState.longPressTimer);
        touchState.longPressTimer = null;
      }
    }
    if (touchState.moved) {
      var stepDx = touchState.lastX - clientX;
      var stepDy = touchState.lastY - clientY;
      touchState.lastX = clientX;
      touchState.lastY = clientY;
      if (Math.abs(stepDx) > 1 || Math.abs(stepDy) > 1) {
        sendCommand({ type: 'wheel', deltaX: Math.round(stepDx * 1.35), deltaY: Math.round(stepDy * 1.35) });
      }
    }
  }

  function handleTouchEnd() {
    if (!touchState.active) return;
    if (touchState.longPressTimer) {
      clearTimeout(touchState.longPressTimer);
      touchState.longPressTimer = null;
    }
    if (!touchState.moved && !touchState.longPressFired) {
      var pt = normalizePoint(touchState.startX, touchState.startY, touchState.rect);
      sendCommand({ type: 'tap', x: pt.x, y: pt.y });
    }
    touchState.active = false;
  }

  function stopRemoteVideoIfActive(vidId) {
    if (!vidId || !serverOrigin || !sessionToken) return;
    xhrJson('POST', serverOrigin + '/api/video/stop/' + encodeURIComponent(vidId), {}, sessionToken, function () {});
  }

  function openNativeVideoModal() {
    var modal = byId('video-modal');
    var titleEl = byId('video-title');
    var videoEl = byId('native-video');
    if (!modal || !videoEl) return;

    var reqGen = ++videoModalGen;
    setHidden(modal, false);
    titleEl.textContent = 'Đang trích xuất luồng Video HD gốc chuẩn H.264 cho iPad 4...';

    if (audioEnabled) {
      toggleLiveAudio(false);
    }

    xhrJson('POST', serverOrigin + '/api/video/prepare', {}, sessionToken, function (err, data) {
      if (reqGen !== videoModalGen) {
        if (data && data.videoId) {
          stopRemoteVideoIfActive(data.videoId);
        }
        return;
      }
      if (err || !data || !data.ok) {
        titleEl.textContent = 'Không tìm thấy video tương thích trên trang này (' + (err ? err.message : 'Lỗi') + ')';
        return;
      }
      activeVideoId = data.videoId || '';
      titleEl.textContent = (data.title || 'Video HD Gốc') + ' (Bấm Play nếu chưa tự phát)';
      var fullPlayUrl = data.playUrl.indexOf('http') === 0 ? data.playUrl : (serverOrigin + data.playUrl);
      videoEl.src = fullPlayUrl;
      videoEl.load();
      try { videoEl.play(); } catch (_e) {}
    });
  }

  function closeNativeVideoModal() {
    videoModalGen++;
    var vidToStop = activeVideoId;
    activeVideoId = '';
    var modal = byId('video-modal');
    var videoEl = byId('native-video');
    if (videoEl) {
      try { videoEl.pause(); } catch (_e) {}
      videoEl.src = '';
      try { videoEl.load(); } catch (_e) {}
    }
    setHidden(modal, true);
    if (vidToStop) {
      stopRemoteVideoIfActive(vidToStop);
    }
  }

  function toggleLiveAudio(forceState) {
    var audioEl = byId('live-audio');
    var btn = byId('btn-audio');
    if (!audioEl || !btn) return;
    var next = typeof forceState === 'boolean' ? forceState : !audioEnabled;
    audioEnabled = next;
    if (audioEnabled) {
      audioEl.src = serverOrigin + '/api/audio.mp3?token=' + encodeURIComponent(sessionToken) + '&t=' + Date.now();
      try { audioEl.play(); } catch (_e) {}
      btn.textContent = 'Tiếng: Bật';
      btn.className = 'action-btn video-highlight';
    } else {
      try { audioEl.pause(); } catch (_e) {}
      audioEl.src = '';
      btn.textContent = 'Tiếng: Tắt';
      btn.className = 'action-btn';
    }
  }

  function triggerSleepServer() {
    showToast('Đang đưa máy chủ vào chế độ tạm nghỉ...', 3000);
    xhrJson('POST', serverOrigin + '/api/system/sleep', {}, sessionToken, function () {
      if (codespaceConfig && codespaceConfig.githubToken && codespaceConfig.codespaceName) {
        var stopXhr = new XMLHttpRequest();
        stopXhr.open('POST', 'https://api.github.com/user/codespaces/' + encodeURIComponent(codespaceConfig.codespaceName) + '/stop', true);
        stopXhr.setRequestHeader('Authorization', 'Bearer ' + codespaceConfig.githubToken);
        stopXhr.setRequestHeader('Accept', 'application/vnd.github+json');
        stopXhr.send();
      }
      disconnect();
      setHidden(byId('browser-workspace'), true);
      setHidden(byId('wakeup-screen'), false);
      var statusEl = byId('wakeup-status');
      if (statusEl) statusEl.textContent = 'Máy chủ đã tạm nghỉ thành công để tiết kiệm 60 giờ miễn phí.';
    });
  }

  function bindDomOnce() {
    if (domBound) return;
    var canvas = byId('screen-canvas');
    if (!canvas) return;
    domBound = true;

    canvas.addEventListener('touchstart', function (e) {
      if (e.touches && e.touches.length === 1) {
        e.preventDefault();
        handleTouchStart(e.touches[0].clientX, e.touches[0].clientY, canvas.getBoundingClientRect());
      }
    }, false);

    canvas.addEventListener('touchmove', function (e) {
      if (e.touches && e.touches.length === 1) {
        e.preventDefault();
        handleTouchMove(e.touches[0].clientX, e.touches[0].clientY, canvas.getBoundingClientRect());
      }
    }, false);

    canvas.addEventListener('touchend', function (e) {
      e.preventDefault();
      handleTouchEnd();
    }, false);

    canvas.addEventListener('mousedown', function (e) {
      handleTouchStart(e.clientX, e.clientY, canvas.getBoundingClientRect());
    }, false);
    canvas.addEventListener('mousemove', function (e) {
      handleTouchMove(e.clientX, e.clientY, canvas.getBoundingClientRect());
    }, false);
    canvas.addEventListener('mouseup', function () {
      handleTouchEnd();
    }, false);

    byId('btn-back').addEventListener('click', function () { sendCommand({ type: 'back' }); });
    byId('btn-forward').addEventListener('click', function () { sendCommand({ type: 'forward' }); });
    byId('btn-reload').addEventListener('click', function () { sendCommand({ type: 'reload' }); });
    byId('url-form').addEventListener('submit', function (e) {
      if (e && e.preventDefault) e.preventDefault();
      var val = byId('url-input').value;
      if (val) sendCommand({ type: 'navigate', url: val });
      byId('url-input').blur();
    });

    byId('btn-home').addEventListener('click', function () {
      setHidden(byId('speed-dial-modal'), false);
    });
    byId('btn-close-home').addEventListener('click', function () {
      setHidden(byId('speed-dial-modal'), true);
    });

    var tiles = document.querySelectorAll ? document.querySelectorAll('.speed-tile') : [];
    var i;
    for (i = 0; i < tiles.length; i++) {
      (function (tile) {
        tile.addEventListener('click', function () {
          var u = tile.getAttribute('data-url');
          sendCommand({ type: 'navigate', url: u });
          setHidden(byId('speed-dial-modal'), true);
        });
      })(tiles[i]);
    }

    byId('btn-tabs').addEventListener('click', function () {
      setHidden(byId('tabs-drawer'), false);
    });
    byId('btn-close-tabs').addEventListener('click', function () {
      setHidden(byId('tabs-drawer'), true);
    });
    byId('btn-new-tab').addEventListener('click', function () {
      sendCommand({ type: 'newTab', url: 'https://www.google.com' });
      setHidden(byId('tabs-drawer'), true);
    });

    byId('btn-keyboard').addEventListener('click', function () {
      var dr = byId('vn-input-drawer');
      var currentlyHidden = String(dr.className || '').indexOf('is-hidden') !== -1 || dr.style.display === 'none';
      setDrawerVisible(dr, currentlyHidden);
      if (currentlyHidden) byId('vn-textarea').focus();
    });
    byId('btn-close-keyboard').addEventListener('click', function () {
      setDrawerVisible(byId('vn-input-drawer'), false);
    });
    byId('btn-send-text').addEventListener('click', function () {
      var ta = byId('vn-textarea');
      if (ta.value) {
        sendCommand({ type: 'insertText', text: ta.value });
        ta.value = '';
      }
    });
    byId('btn-send-enter').addEventListener('click', function () {
      var ta = byId('vn-textarea');
      if (ta.value) {
        sendCommand({ type: 'insertText', text: ta.value }, function () {
          sendCommand({ type: 'pressKey', key: 'Enter' });
        });
        ta.value = '';
      } else {
        sendCommand({ type: 'pressKey', key: 'Enter' });
      }
    });
    byId('btn-key-enter').addEventListener('click', function () { sendCommand({ type: 'pressKey', key: 'Enter' }); });
    byId('btn-key-backspace').addEventListener('click', function () { sendCommand({ type: 'pressKey', key: 'Backspace' }); });
    byId('btn-key-tab').addEventListener('click', function () { sendCommand({ type: 'pressKey', key: 'Tab' }); });
    byId('btn-key-selectall').addEventListener('click', function () { sendCommand({ type: 'pressKey', key: 'SelectAll' }); });

    byId('btn-video').addEventListener('click', openNativeVideoModal);
    byId('btn-close-video').addEventListener('click', closeNativeVideoModal);
    byId('btn-audio').addEventListener('click', function () { toggleLiveAudio(); });
    byId('btn-sleep').addEventListener('click', triggerSleepServer);

    byId('btn-settings').addEventListener('click', function () {
      setHidden(byId('settings-modal'), false);
    });
    byId('btn-close-settings').addEventListener('click', function () {
      setHidden(byId('settings-modal'), true);
    });

    var presetBtns = document.querySelectorAll ? document.querySelectorAll('.preset-btn') : [];
    for (i = 0; i < presetBtns.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          currentPreset = btn.getAttribute('data-preset') || 'balanced';
          var j;
          for (j = 0; j < presetBtns.length; j++) {
            presetBtns[j].className = 'small-btn preset-btn' + (presetBtns[j] === btn ? ' active-preset' : '');
          }
          syncOrientation(false);
        });
      })(presetBtns[i]);
    }

    byId('btn-zoom-in').addEventListener('click', function () {
      currentZoom = Math.min(2.0, currentZoom + 0.15);
      sendCommand({ type: 'zoom', factor: currentZoom });
    });
    byId('btn-zoom-out').addEventListener('click', function () {
      currentZoom = Math.max(0.6, currentZoom - 0.15);
      sendCommand({ type: 'zoom', factor: currentZoom });
    });
    byId('btn-zoom-reset').addEventListener('click', function () {
      currentZoom = 1.0;
      sendCommand({ type: 'zoom', factor: 1.0 });
    });

    byId('btn-collapse-bar').addEventListener('click', function () {
      setHidden(byId('toolbar'), true);
      setHidden(byId('btn-expand-bar'), false);
      byId('canvas-container').className = 'canvas-container fullscreen-canvas';
    });
    byId('btn-expand-bar').addEventListener('click', function () {
      setHidden(byId('toolbar'), false);
      setHidden(byId('btn-expand-bar'), true);
      byId('canvas-container').className = 'canvas-container';
    });

    if (global.addEventListener) {
      global.addEventListener('orientationchange', function () {
        setTimeout(function () { syncOrientation(false); }, 250);
      });
      global.addEventListener('resize', function () {
        setTimeout(function () { syncOrientation(true); }, 250);
      });
    }
  }

  function disconnect() {
    transportMode = 'disconnected';
    lastTabsSignature = '';
    if (wsWatchdog) {
      clearTimeout(wsWatchdog);
      wsWatchdog = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    detachWebSocket();
    if (audioEnabled) {
      toggleLiveAudio(false);
    }
  }

  function connect(opts, optCallback) {
    disconnect();
    bindDomOnce();
    ensureReusableImage();

    serverOrigin = trimSlash(opts.serverOrigin || global.location.origin);
    codespaceConfig = opts.codespaceConfig || null;
    lastFrameSeq = 0;
    lastSentOrientation = '';
    lastSentPreset = '';
    transportMode = 'connecting';

    xhrJson(
      'POST',
      serverOrigin + '/api/auth/login',
      { password: opts.password },
      null,
      function (err, data) {
        if (err || !data || !data.ok) {
          transportMode = 'disconnected';
          var wakeStatus = byId('wakeup-status');
          if (wakeStatus) {
            wakeStatus.textContent = 'Đăng nhập thất bại: Sai mật khẩu hoặc máy chủ chưa sẵn sàng.';
          }
          if (optCallback) optCallback(err || new Error('AUTH_FAILED'));
          return;
        }
        sessionToken = data.token;
        setHidden(byId('wakeup-screen'), true);
        setHidden(byId('browser-workspace'), false);

        connectWebSocket(opts);
        if (optCallback) optCallback(null);
      }
    );
  }

  global.IPad4BrowserClient = {
    connect: connect,
    disconnect: disconnect,
    sendCommand: sendCommand,
    renderFrame: renderFrame,
    handleTouchStart: handleTouchStart,
    handleTouchMove: handleTouchMove,
    handleTouchEnd: handleTouchEnd,
    getTransportMode: function () { return transportMode; }
  };
})(typeof window !== 'undefined' ? window : this);
