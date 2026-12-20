'use strict';

const { spawn, execFile } = require('node:child_process');

function defaultDetectPulse(ffmpegBin) {
  if (process.platform !== 'linux') {
    return Promise.resolve({ available: false, reason: 'non-linux-host' });
  }
  return new Promise((resolve) => {
    execFile('pactl', ['info'], { timeout: 3000 }, (pactlErr) => {
      if (pactlErr) {
        resolve({ available: false, reason: 'no-pulseaudio' });
        return;
      }
      execFile(ffmpegBin, ['-version'], { timeout: 3000 }, (ffErr) => {
        if (ffErr) {
          resolve({ available: false, reason: 'no-ffmpeg' });
          return;
        }
        resolve({ available: true });
      });
    });
  });
}

function createAudioService({
  ffmpegBin = 'ffmpeg',
  pulseSource = 'virtual_speaker.monitor',
  spawnFn = spawn,
  detectFn,
  statusTtlMs = 20000
} = {}) {
  const activeProcs = new Set();
  const checkFn = detectFn || (() => defaultDetectPulse(ffmpegBin));
  let cachedStatus = null;
  let cachedAt = 0;

  async function getStatus() {
    const now = Date.now();
    if (cachedStatus && now - cachedAt < statusTtlMs) {
      return cachedStatus;
    }
    cachedStatus = await checkFn();
    cachedAt = now;
    return cachedStatus;
  }

  async function streamMp3(req, res) {
    const status = await getStatus();
    if (!status.available) {
      res.writeHead(503, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({ ok: false, error: 'AUDIO_UNAVAILABLE', reason: status.reason || 'unavailable' }));
      return;
    }

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      'nobuffer',
      '-flags',
      'low_delay',
      '-f',
      'pulse',
      '-i',
      pulseSource,
      '-ac',
      '2',
      '-ar',
      '44100',
      '-codec:a',
      'libmp3lame',
      '-b:a',
      '128k',
      '-flush_packets',
      '1',
      '-f',
      'mp3',
      'pipe:1'
    ];

    const proc = spawnFn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (proc.stderr && typeof proc.stderr.resume === 'function') {
      proc.stderr.resume();
    }
    activeProcs.add(proc);

    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });

    proc.stdout.pipe(res);

    function cleanup() {
      if (activeProcs.has(proc)) {
        activeProcs.delete(proc);
        try {
          proc.kill('SIGTERM');
        } catch (_e) {}
      }
    }

    if (typeof res.on === 'function') {
      res.on('close', cleanup);
      res.on('error', cleanup);
    }
    if (typeof req.on === 'function') {
      req.on('close', cleanup);
      req.on('error', cleanup);
    }
    proc.on('exit', cleanup);
    proc.on('error', cleanup);
  }

  function stopAll() {
    for (const proc of [...activeProcs]) {
      activeProcs.delete(proc);
      try {
        proc.kill('SIGTERM');
      } catch (_e) {}
    }
  }

  return {
    getStatus,
    streamMp3,
    stopAll
  };
}

module.exports = {
  createAudioService
};
