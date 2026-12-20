'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');

function isSafePublicMediaUrl(urlStr, allowLoopback = false) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch (_e) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (allowLoopback) {
    return true;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  let checkHost = host;
  if (host.includes(':')) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host === '::') {
      return false;
    }
    const mappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedDotted) {
      checkHost = mappedDotted[1];
    } else {
      const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (mappedHex) {
        const hi = parseInt(mappedHex[1], 16);
        const lo = parseInt(mappedHex[2], 16);
        checkHost = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }

  const ipv4 = checkHost.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return false;
    }
  }
  return true;
}

function isH264(vcodec) {
  return /^avc1|^h264/i.test(String(vcodec || ''));
}

function isAacOrMp3(acodec) {
  return /^mp4a|^aac|^mp3/i.test(String(acodec || ''));
}

function selectBestIPad4Format(ytDlpInfo) {
  if (!ytDlpInfo || typeof ytDlpInfo !== 'object') {
    throw new Error('NO_VIDEO_FORMATS');
  }
  const formats = Array.isArray(ytDlpInfo.formats) ? ytDlpInfo.formats.filter((f) => f && f.url) : [];

  if (formats.length === 0 && ytDlpInfo.url) {
    return {
      mode: 'proxy-mp4',
      url: ytDlpInfo.url,
      headers: ytDlpInfo.http_headers || {},
      width: ytDlpInfo.width || 0,
      height: ytDlpInfo.height || 0
    };
  }

  // 1. Progressive MP4 with H.264 video + AAC/MP3 audio <= 720p
  const progressiveCandidates = formats
    .filter((f) => {
      const extOk = String(f.ext || '').toLowerCase() === 'mp4';
      const hasV = f.vcodec && f.vcodec !== 'none' && isH264(f.vcodec);
      const hasA = f.acodec && f.acodec !== 'none' && isAacOrMp3(f.acodec);
      const heightOk = !f.height || f.height <= 720;
      const directHttp = !/^m3u8/i.test(String(f.protocol || ''));
      return extOk && hasV && hasA && heightOk && directHttp;
    })
    .sort((a, b) => (b.height || 360) - (a.height || 360));

  if (progressiveCandidates.length > 0) {
    const best = progressiveCandidates[0];
    return {
      mode: 'proxy-mp4',
      url: best.url,
      headers: best.http_headers || ytDlpInfo.http_headers || {},
      width: best.width || 0,
      height: best.height || 0
    };
  }

  // 2. Fallback to HLS mux/transcode: prefer H.264 video <= 720p so ffmpeg can -c:v copy
  const videoCandidates = formats
    .filter((f) => f.vcodec && f.vcodec !== 'none' && (!f.height || f.height <= 720))
    .sort((a, b) => {
      const aH264 = isH264(a.vcodec) ? 1 : 0;
      const bH264 = isH264(b.vcodec) ? 1 : 0;
      if (aH264 !== bH264) return bH264 - aH264;
      return (b.height || 360) - (a.height || 360);
    });

  const bestVideo =
    videoCandidates[0] ||
    formats.filter((f) => f.vcodec && f.vcodec !== 'none').sort((a, b) => (a.height || 9999) - (b.height || 9999))[0];

  if (!bestVideo) {
    throw new Error('NO_COMPATIBLE_VIDEO_STREAM');
  }

  const audioCandidates = formats
    .filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
    .sort((a, b) => {
      const aAac = isAacOrMp3(a.acodec) ? 1 : 0;
      const bAac = isAacOrMp3(b.acodec) ? 1 : 0;
      if (aAac !== bAac) return bAac - aAac;
      return (b.abr || 0) - (a.abr || 0);
    });

  const bestAudio = audioCandidates[0] || (bestVideo.acodec && bestVideo.acodec !== 'none' ? bestVideo : null);

  return {
    mode: 'hls-transcode',
    videoUrl: bestVideo.url,
    audioUrl: bestAudio && bestAudio !== bestVideo ? bestAudio.url : null,
    videoCodec: bestVideo.vcodec || '',
    height: bestVideo.height || 0,
    headers: bestVideo.http_headers || ytDlpInfo.http_headers || {}
  };
}

function defaultExecYtDlp(ytDlpBin, targetUrl, cookieFilePath) {
  return new Promise((resolve, reject) => {
    const args = ['-J', '--no-playlist', '--no-warnings'];
    if (cookieFilePath) {
      args.push('--cookies', cookieFilePath);
    }
    args.push(targetUrl);
    execFile(ytDlpBin, args, { maxBuffer: 16 * 1024 * 1024, timeout: 35000 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (parseErr) {
        reject(parseErr);
      }
    });
  });
}

function createVideoService({
  tempDir = path.join(os.tmpdir(), 'ipad4-video-cache'),
  ytDlpBin = 'yt-dlp',
  ffmpegBin = 'ffmpeg',
  execJsonFn,
  spawnFn = spawn,
  allowLoopbackForTests = false
} = {}) {
  fs.mkdirSync(tempDir, { recursive: true });
  const activeStreams = new Map(); // videoId -> { id, mode, url, headers, dir, proc, title, createdAt }

  function stopVideo(videoId) {
    const entry = activeStreams.get(videoId);
    if (!entry) return;
    activeStreams.delete(videoId);
    if (entry.proc) {
      try {
        entry.proc.kill('SIGTERM');
      } catch (_e) {}
    }
    if (entry.dir && fs.existsSync(entry.dir)) {
      try {
        fs.rmSync(entry.dir, { recursive: true, force: true });
      } catch (_e) {}
    }
  }

  function pruneOldStreams() {
    while (activeStreams.size >= 2) {
      const oldestKey = activeStreams.keys().next().value;
      if (!oldestKey) break;
      stopVideo(oldestKey);
    }
  }

  function startHlsProcess(videoId, chosen, title) {
    const streamDir = path.join(tempDir, videoId);
    fs.mkdirSync(streamDir, { recursive: true });
    const outM3u8 = path.join(streamDir, 'index.m3u8');

    const headerLines = Object.entries(chosen.headers || {})
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join('');

    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (headerLines) {
      args.push('-headers', headerLines);
    }
    args.push('-i', chosen.videoUrl);
    if (chosen.audioUrl) {
      if (headerLines) {
        args.push('-headers', headerLines);
      }
      args.push('-i', chosen.audioUrl);
    }

    const canCopyVideo = isH264(chosen.videoCodec) && (!chosen.height || chosen.height <= 720);
    if (canCopyVideo) {
      args.push('-c:v', 'copy');
    } else {
      args.push(
        '-vf',
        "scale='trunc(min(1280,iw)/2)*2':-2",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-profile:v',
        'main',
        '-level',
        '3.1',
        '-pix_fmt',
        'yuv420p'
      );
    }

    args.push(
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-ar',
      '44100',
      '-b:a',
      '128k',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_list_size',
      '0',
      '-hls_flags',
      'independent_segments',
      outM3u8
    );

    const proc = spawnFn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    if (proc.stderr && typeof proc.stderr.resume === 'function') {
      proc.stderr.resume();
    }
    proc.on('error', () => {});

    activeStreams.set(videoId, {
      id: videoId,
      mode: 'hls',
      dir: streamDir,
      proc,
      title,
      createdAt: Date.now()
    });
  }

  async function prepareVideo({ pageUrl, domVideoSrc, cookieContent }) {
    pruneOldStreams();

    if (domVideoSrc && !isSafePublicMediaUrl(domVideoSrc, allowLoopbackForTests)) {
      throw new Error('UNSAFE_MEDIA_URL');
    }
    if (pageUrl && !isSafePublicMediaUrl(pageUrl, allowLoopbackForTests)) {
      throw new Error('UNSAFE_MEDIA_URL');
    }

    let cookieFile = null;
    if (cookieContent && String(cookieContent).trim()) {
      cookieFile = path.join(tempDir, 'cookies-' + crypto.randomBytes(8).toString('hex') + '.txt');
      fs.writeFileSync(cookieFile, String(cookieContent), { mode: 0o600 });
    }

    const runYtDlp = execJsonFn || ((url, cFile) => defaultExecYtDlp(ytDlpBin, url, cFile));
    let info = null;
    try {
      if (pageUrl) {
        info = await runYtDlp(pageUrl, cookieFile);
      }
    } catch (_err) {
      info = null;
    } finally {
      if (cookieFile && fs.existsSync(cookieFile)) {
        try {
          fs.unlinkSync(cookieFile);
        } catch (_e) {}
      }
    }

    const videoId = 'vid-' + crypto.randomBytes(8).toString('hex');

    if (!info && domVideoSrc) {
      if (!isSafePublicMediaUrl(domVideoSrc, allowLoopbackForTests)) {
        throw new Error('UNSAFE_MEDIA_URL');
      }
      activeStreams.set(videoId, {
        id: videoId,
        mode: 'proxy-mp4',
        url: domVideoSrc,
        headers: {},
        title: 'Video trực tiếp',
        createdAt: Date.now()
      });
      return {
        videoId,
        mode: 'proxy-mp4',
        playPath: `/api/video/proxy/${videoId}`,
        title: 'Video trực tiếp'
      };
    }

    if (!info) {
      throw new Error('VIDEO_EXTRACTION_FAILED');
    }

    const chosen = selectBestIPad4Format(info);
    const title = String(info.title || 'Video HD');

    if (chosen.mode === 'proxy-mp4') {
      if (!isSafePublicMediaUrl(chosen.url, allowLoopbackForTests)) {
        throw new Error('UNSAFE_MEDIA_URL');
      }
      activeStreams.set(videoId, {
        id: videoId,
        mode: 'proxy-mp4',
        url: chosen.url,
        headers: chosen.headers || {},
        title,
        createdAt: Date.now()
      });
      return {
        videoId,
        mode: 'proxy-mp4',
        playPath: `/api/video/proxy/${videoId}`,
        title
      };
    }

    if (
      !isSafePublicMediaUrl(chosen.videoUrl, allowLoopbackForTests) ||
      (chosen.audioUrl && !isSafePublicMediaUrl(chosen.audioUrl, allowLoopbackForTests))
    ) {
      throw new Error('UNSAFE_MEDIA_URL');
    }

    startHlsProcess(videoId, chosen, title);
    return {
      videoId,
      mode: 'hls',
      playPath: `/api/video/hls/${videoId}/index.m3u8`,
      title
    };
  }

  function getStreamInfo(videoId) {
    return activeStreams.get(videoId) || null;
  }

  function proxyMp4Stream(videoId, req, res, redirectDepth = 0, overrideUrl = null) {
    const entry = activeStreams.get(videoId);
    if (!entry || entry.mode !== 'proxy-mp4') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'VIDEO_NOT_FOUND' }));
      return;
    }

    const targetUrl = overrideUrl || entry.url;
    if (!isSafePublicMediaUrl(targetUrl, allowLoopbackForTests) || redirectDepth > 4) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'UPSTREAM_REDIRECT_BLOCKED' }));
      return;
    }

    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const outHeaders = { ...(entry.headers || {}) };
    if (req.headers && req.headers.range) {
      outHeaders.Range = req.headers.range;
    }

    const upReq = client.request(
      parsed,
      {
        method: 'GET',
        headers: outHeaders
      },
      (upRes) => {
        if ([301, 302, 303, 307, 308].includes(upRes.statusCode) && upRes.headers.location) {
          upRes.resume();
          const nextUrl = new URL(upRes.headers.location, targetUrl).toString();
          proxyMp4Stream(videoId, req, res, redirectDepth + 1, nextUrl);
          return;
        }

        const respHeaders = {
          'Content-Type': upRes.headers['content-type'] || 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*'
        };
        if (upRes.headers['content-length']) {
          respHeaders['Content-Length'] = upRes.headers['content-length'];
        }
        if (upRes.headers['content-range']) {
          respHeaders['Content-Range'] = upRes.headers['content-range'];
        }
        res.writeHead(upRes.statusCode || 200, respHeaders);
        upRes.pipe(res);
      }
    );

    upReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
      }
      res.end();
    });

    const abortUpstream = () => {
      if (!res.writableEnded) {
        upReq.destroy();
      }
    };
    if (typeof res.on === 'function') {
      res.on('close', abortUpstream);
      res.on('error', abortUpstream);
    } else if (typeof req.on === 'function') {
      req.on('close', () => upReq.destroy());
    }
    upReq.end();
  }

  function serveHlsFile(videoId, fileName, res) {
    if (!fileName || !/^[a-zA-Z0-9._-]+$/.test(fileName) || fileName.includes('..')) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('BAD_FILENAME');
      return;
    }

    const entry = activeStreams.get(videoId);
    if (!entry || entry.mode !== 'hls' || !entry.dir) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('STREAM_NOT_FOUND');
      return;
    }

    const fullPath = path.resolve(entry.dir, fileName);
    const resolvedBase = path.resolve(entry.dir) + path.sep;
    if (!fullPath.startsWith(resolvedBase)) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('BAD_PATH');
      return;
    }

    const maxWaitMs = fileName.endsWith('.m3u8') ? 10000 : 3000;
    const started = Date.now();

    function trySend() {
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
        const stat = fs.statSync(fullPath);
        if (fileName.endsWith('.m3u8')) {
          const data = fs.readFileSync(fullPath);
          res.writeHead(200, {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Content-Length': data.length,
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(data);
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*'
        });
        if (typeof res.write === 'function') {
          const stream = fs.createReadStream(fullPath);
          stream.on('error', () => res.end());
          stream.pipe(res);
        } else {
          res.end(fs.readFileSync(fullPath));
        }
        return;
      }
      if (Date.now() - started >= maxWaitMs) {
        res.writeHead(504, { 'Content-Type': 'text/plain' });
        res.end('HLS_TIMEOUT');
        return;
      }
      setTimeout(trySend, 150);
    }

    trySend();
  }

  function cleanupAll() {
    for (const id of [...activeStreams.keys()]) {
      stopVideo(id);
    }
  }

  return {
    prepareVideo,
    getStreamInfo,
    proxyMp4Stream,
    serveHlsFile,
    stopVideo,
    cleanupAll
  };
}

module.exports = {
  isSafePublicMediaUrl,
  selectBestIPad4Format,
  createVideoService
};
