/* Strict ECMAScript 5 — iPad 4 Cloud Wake-Up & Full-Screen Launcher */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'ipad4_saved_password_v1';
  var cachedTunnelKey = '';
  var cachedTunnelInfo = null;

  function byId(id) {
    return document.getElementById(id);
  }

  function setHidden(el, hidden) {
    if (!el) return;
    var cur = String(el.className || '');
    var cleaned = cur.replace(/(?:^|\s+)is-hidden(?=\s+|$)/g, '').replace(/^\s+|\s+$/g, '');
    el.className = hidden ? (cleaned ? cleaned + ' is-hidden' : 'is-hidden') : cleaned;
  }

  function setStatus(text) {
    var el = byId('wakeup-status');
    if (el) el.textContent = text;
  }

  function xhrRequest(method, url, headers, bodyStr, callback) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    function finish(err, status, text) {
      if (finished) return;
      finished = true;
      callback(err, status, text);
    }
    xhr.open(method, url, true);
    if (headers) {
      var k;
      for (k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k)) {
          xhr.setRequestHeader(k, headers[k]);
        }
      }
    }
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status === 0) {
        finish(new Error('NETWORK_ERROR'), 0, '');
        return;
      }
      finish(null, xhr.status, xhr.responseText || '');
    };
    xhr.onerror = function () {
      finish(new Error('NETWORK_ERROR'), 0, '');
    };
    if (bodyStr) {
      xhr.send(bodyStr);
    } else {
      xhr.send();
    }
  }

  function decodeBase64Json(b64Str) {
    var clean = String(b64Str || '').replace(/\s+/g, '');
    var bin = global.atob(clean);
    var bytes = new Array(bin.length);
    var i;
    for (i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) & 0xff;
    }
    var utf8 = global.IPad4Crypto.bytesToUtf8(bytes);
    return JSON.parse(utf8);
  }

  function waitForCodespaceAvailable(cfg, pollIntervalMs, attemptsLeft, callback) {
    var url = 'https://api.github.com/user/codespaces/' + encodeURIComponent(cfg.codespaceName);
    var headers = {
      Authorization: 'Bearer ' + cfg.githubToken,
      Accept: 'application/vnd.github+json'
    };

    xhrRequest('GET', url, headers, null, function (err, status, text) {
      if (err || status !== 200) {
        callback(new Error('CODESPACE_QUERY_FAILED'));
        return;
      }
      var info;
      try {
        info = JSON.parse(text);
      } catch (_e) {
        callback(new Error('INVALID_GITHUB_JSON'));
        return;
      }

      if (info.state === 'Available') {
        callback(null, info);
        return;
      }

      if (attemptsLeft <= 0) {
        callback(new Error('CODESPACE_WAKE_TIMEOUT'));
        return;
      }

      if (info.state === 'Shutdown' || info.state === 'Stopped' || info.state === 'Archived') {
        setStatus('Máy chủ 8GB RAM đang nghỉ — Đang gửi lệnh đánh thức...');
        xhrRequest('POST', url + '/start', headers, '{}', function (startErr, startStatus) {
          if (startErr || (startStatus !== 200 && startStatus !== 202)) {
            callback(new Error('CODESPACE_START_FAILED'));
            return;
          }
          setTimeout(function () {
            waitForCodespaceAvailable(cfg, pollIntervalMs, attemptsLeft - 1, callback);
          }, pollIntervalMs);
        });
        return;
      }

      setStatus('Máy chủ Cloud đang khởi động (' + info.state + ')... vui lòng đợi ~15-30 giây.');
      setTimeout(function () {
        waitForCodespaceAvailable(cfg, pollIntervalMs, attemptsLeft - 1, callback);
      }, pollIntervalMs);
    });
  }

  function pollTunnelAndHealth(cfg, password, pollIntervalMs, attemptsLeft, callback) {
    var branch = cfg.branch || 'gh-pages';
    var contentsUrl =
      'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner) +
      '/' +
      encodeURIComponent(cfg.repo) +
      '/contents/tunnel-status.enc.json?ref=' +
      encodeURIComponent(branch) +
      '&t=' +
      Date.now();

    var headers = {
      Authorization: 'Bearer ' + cfg.githubToken,
      Accept: 'application/vnd.github+json'
    };

    xhrRequest('GET', contentsUrl, headers, null, function (err, status, text) {
      if (!err && status === 200) {
        try {
          var meta = JSON.parse(text);
          var cacheIdentity = (meta.sha || meta.content || '') + ':' + password.length;
          var tunnelInfo;
          if (cachedTunnelInfo && cachedTunnelKey === cacheIdentity) {
            tunnelInfo = cachedTunnelInfo;
          } else {
            var encEnvelope = decodeBase64Json(meta.content);
            tunnelInfo = global.IPad4Crypto.decryptLauncherPayload(encEnvelope, password);
            cachedTunnelKey = cacheIdentity;
            cachedTunnelInfo = tunnelInfo;
          }
          if (tunnelInfo && tunnelInfo.tunnelUrl) {
            var healthUrl = String(tunnelInfo.tunnelUrl).replace(/\/+$/, '') + '/api/health';
            xhrRequest('GET', healthUrl, null, null, function (hErr, hStatus) {
              if (!hErr && hStatus === 200) {
                callback(null, tunnelInfo.tunnelUrl);
                return;
              }
              retryOrFail();
            });
            return;
          }
        } catch (_parseErr) {
          /* Retry while tunnel status is being updated */
        }
      }
      retryOrFail();
    });

    function retryOrFail() {
      if (attemptsLeft <= 0) {
        if (cfg.directUrl) {
          var fbWrap = byId('fallback-direct-wrap');
          var fbBtn = byId('btn-direct-fallback');
          if (fbWrap && fbBtn) {
            fbBtn.href = cfg.directUrl;
            setHidden(fbWrap, false);
          }
        }
        callback(new Error('TUNNEL_WAIT_TIMEOUT'));
        return;
      }
      setStatus('Đang mở đường hầm HTTPS bảo mật tới iPad 4...');
      setTimeout(function () {
        pollTunnelAndHealth(cfg, password, pollIntervalMs, attemptsLeft - 1, callback);
      }, pollIntervalMs);
    }
  }

  function wakeAndConnect(password, remember, options, optCallback) {
    var opts = options || {};
    var pollMs = opts.pollIntervalMs || 2500;
    var done = optCallback || function () {};

    if (!password) {
      setStatus('Vui lòng nhập mật khẩu bảo vệ.');
      done(new Error('PASSWORD_EMPTY'));
      return;
    }

    if (global.localStorage) {
      try {
        if (remember) {
          global.localStorage.setItem(STORAGE_KEY, password);
        } else {
          global.localStorage.removeItem(STORAGE_KEY);
        }
      } catch (_e) {}
    }

    setStatus('Đang kiểm tra & giải mã cấu hình máy chủ...');
    xhrRequest('GET', 'launcher-config.enc.json?t=' + Date.now(), null, null, function (err, status, text) {
      if (err || status === 404 || !text) {
        setStatus('Đang kết nối trực tiếp vào máy chủ...');
        global.IPad4BrowserClient.connect({
          serverOrigin: global.location.origin,
          password: password
        });
        done(null);
        return;
      }

      setTimeout(function () {
        var cfg;
        try {
          var envelope = JSON.parse(text);
          cfg = global.IPad4Crypto.decryptLauncherPayload(envelope, password);
        } catch (_decErr) {
          setStatus('Sai mật khẩu! Không thể giải mã khóa kết nối máy chủ.');
          done(new Error('INVALID_MAC_OR_PASSWORD'));
          return;
        }

        if (cfg.directUrl) {
          var fbBtn = byId('btn-direct-fallback');
          if (fbBtn) fbBtn.href = cfg.directUrl;
        }

        setStatus('Đã xác thực mật khẩu. Đang kiểm tra trạng thái GitHub Codespace 8GB...');
        waitForCodespaceAvailable(cfg, pollMs, 90, function (wakeErr) {
          if (wakeErr) {
            setStatus('Không thể đánh thức Codespace: ' + wakeErr.message);
            var fbWrap = byId('fallback-direct-wrap');
            if (fbWrap && cfg.directUrl) setHidden(fbWrap, false);
            done(wakeErr);
            return;
          }

          setStatus('Máy chủ đã bật! Đang mở đường hầm hình ảnh bảo mật (lần đầu mất khoảng 1-2 phút)...');
          pollTunnelAndHealth(cfg, password, pollMs, 75, function (tunErr, tunnelUrl) {
            if (tunErr) {
              setStatus('Đường hầm đang bận — bạn có thể bấm nút Cổng dự phòng bên dưới.');
              done(tunErr);
              return;
            }
            setStatus('Kết nối thành công! Đang mở trình duyệt...');
            global.IPad4BrowserClient.connect({
              serverOrigin: tunnelUrl,
              password: password,
              codespaceConfig: cfg
            });
            done(null);
          });
        });
      }, 15);
    });
  }

  function initDom() {
    var btn = byId('btn-wake-connect');
    var input = byId('login-password');
    var rem = byId('remember-password');
    if (!btn || !input) return;

    if (global.localStorage) {
      try {
        var saved = global.localStorage.getItem(STORAGE_KEY);
        if (saved) input.value = saved;
      } catch (_e) {}
    }

    btn.addEventListener('click', function () {
      wakeAndConnect(input.value, rem ? rem.checked : false);
    });
  }

  initDom();

  global.IPad4Launcher = {
    wakeAndConnect: wakeAndConnect
  };
})(typeof window !== 'undefined' ? window : this);
