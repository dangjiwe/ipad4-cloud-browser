'use strict';

const crypto = require('node:crypto');

function isHex(str, minBytes) {
  if (typeof str !== 'string' || str.length % 2 !== 0 || str.length < minBytes * 2) {
    return false;
  }
  return /^[0-9a-fA-F]+$/.test(str);
}

function buildMacMessage(envelope) {
  return (
    String(envelope.v) +
    ':' +
    String(envelope.iter) +
    ':' +
    envelope.saltHex.toLowerCase() +
    ':' +
    envelope.ivHex.toLowerCase() +
    ':' +
    envelope.ctHex.toLowerCase()
  );
}

function encryptLauncherPayload(payloadObj, password, iterations = 50000) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('PASSWORD_REQUIRED');
  }
  const iter = Number.isInteger(iterations) && iterations > 0 ? iterations : 50000;
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iter, 64, 'sha256');
  const aesKey = derived.subarray(0, 32);
  const macKey = derived.subarray(32, 64);

  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  const envelope = {
    v: 1,
    iter,
    saltHex: salt.toString('hex'),
    ivHex: iv.toString('hex'),
    ctHex: ct.toString('hex'),
    macHex: ''
  };
  const mac = crypto
    .createHmac('sha256', macKey)
    .update(Buffer.from(buildMacMessage(envelope), 'utf8'))
    .digest('hex');
  envelope.macHex = mac;
  return envelope;
}

function decryptLauncherPayload(envelope, password) {
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.v !== 1 ||
    !Number.isInteger(envelope.iter) ||
    !Number.isFinite(envelope.iter) ||
    envelope.iter < 1 ||
    envelope.iter > 500000 ||
    !isHex(envelope.saltHex, 8) ||
    !isHex(envelope.ivHex, 16) ||
    envelope.ivHex.length !== 32 ||
    !isHex(envelope.ctHex, 16) ||
    (envelope.ctHex.length / 2) % 16 !== 0 ||
    !isHex(envelope.macHex, 32) ||
    envelope.macHex.length !== 64 ||
    typeof password !== 'string' ||
    password.length === 0
  ) {
    throw new Error('INVALID_MAC_OR_PASSWORD');
  }

  const salt = Buffer.from(envelope.saltHex, 'hex');
  const iv = Buffer.from(envelope.ivHex, 'hex');
  const ct = Buffer.from(envelope.ctHex, 'hex');
  const expectedMac = Buffer.from(envelope.macHex, 'hex');

  const derived = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, envelope.iter, 64, 'sha256');
  const aesKey = derived.subarray(0, 32);
  const macKey = derived.subarray(32, 64);

  const actualMac = crypto
    .createHmac('sha256', macKey)
    .update(Buffer.from(buildMacMessage(envelope), 'utf8'))
    .digest();

  if (actualMac.length !== expectedMac.length || !crypto.timingSafeEqual(actualMac, expectedMac)) {
    throw new Error('INVALID_MAC_OR_PASSWORD');
  }

  try {
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    return JSON.parse(pt.toString('utf8'));
  } catch (_err) {
    throw new Error('INVALID_MAC_OR_PASSWORD');
  }
}

function safeEqualStrings(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB) && String(a).length === String(b).length;
}

function createAuthManager({
  password,
  ttlMs = 12 * 60 * 60 * 1000,
  maxAttemptsPerMinute = 5,
  nowFn = Date.now
}) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('AUTH_PASSWORD_REQUIRED');
  }
  const signingKey = crypto.randomBytes(32);
  const failedByIp = new Map();

  function pruneAttempts(ip, now) {
    const arr = failedByIp.get(ip);
    if (!arr) return [];
    const cutoff = now - 60_000;
    const recent = arr.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      failedByIp.delete(ip);
    } else {
      failedByIp.set(ip, recent);
    }
    return recent;
  }

  function login(candidatePassword, ip = 'unknown') {
    const now = nowFn();
    const keyIp = String(ip || 'unknown');
    const recent = pruneAttempts(keyIp, now);
    if (recent.length >= maxAttemptsPerMinute) {
      return { ok: false, status: 429, error: 'TOO_MANY_ATTEMPTS' };
    }

    if (typeof candidatePassword !== 'string' || !safeEqualStrings(candidatePassword, password)) {
      recent.push(now);
      failedByIp.set(keyIp, recent);
      return { ok: false, status: 401, error: 'INVALID_PASSWORD' };
    }

    const expiresAt = now + ttlMs;
    const nonce = crypto.randomBytes(16).toString('hex');
    const payload = `${expiresAt}.${nonce}`;
    const sig = crypto.createHmac('sha256', signingKey).update(payload, 'utf8').digest('hex');
    return {
      ok: true,
      token: `${payload}.${sig}`,
      expiresAt
    };
  }

  function verifyToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [expStr, nonce, sigHex] = parts;
    if (!/^\d+$/.test(expStr) || !isHex(nonce, 16) || !isHex(sigHex, 32) || sigHex.length !== 64) {
      return false;
    }
    const expiresAt = Number(expStr);
    if (!Number.isFinite(expiresAt) || nowFn() >= expiresAt) {
      return false;
    }
    const payload = `${expStr}.${nonce}`;
    const expectedSig = crypto.createHmac('sha256', signingKey).update(payload, 'utf8').digest();
    const actualSig = Buffer.from(sigHex, 'hex');
    return actualSig.length === expectedSig.length && crypto.timingSafeEqual(actualSig, expectedSig);
  }

  return {
    login,
    verifyToken
  };
}

module.exports = {
  encryptLauncherPayload,
  decryptLauncherPayload,
  createAuthManager
};
