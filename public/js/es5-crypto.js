/* Strict ECMAScript 5 — iOS 8.4.1 Safari Compatible Cryptography */
(function (global) {
  'use strict';

  function utf8ToBytes(str) {
    var bytes = [];
    var i = 0;
    var len = str.length;
    var c, c2, code;
    while (i < len) {
      c = str.charCodeAt(i++);
      if (c >= 0xd800 && c <= 0xdbff && i < len) {
        c2 = str.charCodeAt(i);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          i++;
          code = ((c - 0xd800) << 10) + (c2 - 0xdc00) + 0x10000;
          bytes.push(0xf0 | (code >> 18));
          bytes.push(0x80 | ((code >> 12) & 0x3f));
          bytes.push(0x80 | ((code >> 6) & 0x3f));
          bytes.push(0x80 | (code & 0x3f));
          continue;
        }
      }
      if (c < 0x80) {
        bytes.push(c);
      } else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6));
        bytes.push(0x80 | (c & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12));
        bytes.push(0x80 | ((c >> 6) & 0x3f));
        bytes.push(0x80 | (c & 0x3f));
      }
    }
    return bytes;
  }

  function bytesToUtf8(bytes) {
    var out = [];
    var i = 0;
    var len = bytes.length;
    var b1, b2, b3, b4, cp;
    while (i < len) {
      b1 = bytes[i++];
      if (b1 < 0x80) {
        out.push(String.fromCharCode(b1));
      } else if ((b1 & 0xe0) === 0xc0) {
        if (i >= len) throw new Error('INVALID_UTF8');
        b2 = bytes[i++];
        cp = ((b1 & 0x1f) << 6) | (b2 & 0x3f);
        out.push(String.fromCharCode(cp));
      } else if ((b1 & 0xf0) === 0xe0) {
        if (i + 1 >= len) throw new Error('INVALID_UTF8');
        b2 = bytes[i++];
        b3 = bytes[i++];
        cp = ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        out.push(String.fromCharCode(cp));
      } else if ((b1 & 0xf8) === 0xf0) {
        if (i + 2 >= len) throw new Error('INVALID_UTF8');
        b2 = bytes[i++];
        b3 = bytes[i++];
        b4 = bytes[i++];
        cp =
          ((b1 & 0x07) << 18) |
          ((b2 & 0x3f) << 12) |
          ((b3 & 0x3f) << 6) |
          (b4 & 0x3f);
        cp -= 0x10000;
        out.push(
          String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
        );
      } else {
        throw new Error('INVALID_UTF8');
      }
    }
    return out.join('');
  }

  function isHex(str, minBytes) {
    if (typeof str !== 'string' || str.length % 2 !== 0 || str.length < minBytes * 2) {
      return false;
    }
    return /^[0-9a-fA-F]+$/.test(str);
  }

  function hexToBytes(hex) {
    var out = new Array(hex.length / 2);
    var i;
    for (i = 0; i < hex.length; i += 2) {
      out[i / 2] = parseInt(hex.substr(i, 2), 16);
    }
    return out;
  }

  function bytesToHex(bytes) {
    var hex = '0123456789abcdef';
    var out = new Array(bytes.length * 2);
    var i, b;
    for (i = 0; i < bytes.length; i++) {
      b = bytes[i] & 0xff;
      out[i * 2] = hex.charAt(b >>> 4);
      out[i * 2 + 1] = hex.charAt(b & 0x0f);
    }
    return out.join('');
  }

  /* SHA-256 */
  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  var SHA256_INIT = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];

  var W_BUF = new Array(64);

  function sha256ProcessBlock(H, blockWords, offset) {
    var a = H[0], b = H[1], c = H[2], d = H[3];
    var e = H[4], f = H[5], g = H[6], h = H[7];
    var i, s0, s1, ch, maj, t1, t2, w15, w2;

    for (i = 0; i < 16; i++) {
      W_BUF[i] = blockWords[offset + i] | 0;
    }
    for (i = 16; i < 64; i++) {
      w15 = W_BUF[i - 15];
      w2 = W_BUF[i - 2];
      s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W_BUF[i] = (W_BUF[i - 16] + s0 + W_BUF[i - 7] + s1) | 0;
    }

    for (i = 0; i < 64; i++) {
      s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      ch = (e & f) ^ (~e & g);
      t1 = (h + s1 + ch + SHA256_K[i] + W_BUF[i]) | 0;
      s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      maj = (a & b) ^ (a & c) ^ (b & c);
      t2 = (s0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }

    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }

  function wordsToBytesInto(words, target) {
    var i, w;
    for (i = 0; i < words.length; i++) {
      w = words[i];
      target[i * 4] = (w >>> 24) & 0xff;
      target[i * 4 + 1] = (w >>> 16) & 0xff;
      target[i * 4 + 2] = (w >>> 8) & 0xff;
      target[i * 4 + 3] = w & 0xff;
    }
    return target;
  }

  function wordsToBytes(words) {
    return wordsToBytesInto(words, new Array(words.length * 4));
  }

  function sha256FromState(initH, msgBytes, totalByteLength) {
    var H = initH.slice(0);
    var len = msgBytes.length;
    var bitLenHi = Math.floor((totalByteLength * 8) / 0x100000000);
    var bitLenLo = (totalByteLength * 8) >>> 0;
    var rem = (len + 9) % 64;
    var padZeroBytes = rem === 0 ? 0 : 64 - rem;
    var totalPadded = len + 1 + padZeroBytes + 8;
    var numWords = totalPadded / 4;
    var words = new Array(numWords);
    var i;
    for (i = 0; i < numWords; i++) words[i] = 0;
    for (i = 0; i < len; i++) {
      words[i >>> 2] |= (msgBytes[i] & 0xff) << (24 - (i & 3) * 8);
    }
    words[len >>> 2] |= 0x80 << (24 - (len & 3) * 8);
    words[numWords - 2] = bitLenHi | 0;
    words[numWords - 1] = bitLenLo | 0;

    for (i = 0; i < numWords; i += 16) {
      sha256ProcessBlock(H, words, i);
    }
    return H;
  }

  function sha256Bytes(msgBytes) {
    return wordsToBytes(sha256FromState(SHA256_INIT, msgBytes, msgBytes.length));
  }

  function sha256Hex(str) {
    return bytesToHex(sha256Bytes(utf8ToBytes(str)));
  }

  function createHmacPrecomputed(keyBytes) {
    var k = keyBytes.length > 64 ? sha256Bytes(keyBytes) : keyBytes.slice(0);
    while (k.length < 64) k.push(0);
    var ipadWords = new Array(16);
    var opadWords = new Array(16);
    var i, idx;
    for (i = 0; i < 16; i++) {
      idx = i * 4;
      ipadWords[i] =
        ((k[idx] ^ 0x36) << 24) |
        ((k[idx + 1] ^ 0x36) << 16) |
        ((k[idx + 2] ^ 0x36) << 8) |
        (k[idx + 3] ^ 0x36);
      opadWords[i] =
        ((k[idx] ^ 0x5c) << 24) |
        ((k[idx + 1] ^ 0x5c) << 16) |
        ((k[idx + 2] ^ 0x5c) << 8) |
        (k[idx + 3] ^ 0x5c);
    }
    var innerState = SHA256_INIT.slice(0);
    var outerState = SHA256_INIT.slice(0);
    sha256ProcessBlock(innerState, ipadWords, 0);
    sha256ProcessBlock(outerState, opadWords, 0);
    return { innerState: innerState, outerState: outerState };
  }

  var HMAC_INNER_BUF = new Array(32);

  function hmacWithPrecomputedWords(pre, dataBytes) {
    var innerHashWords = sha256FromState(pre.innerState, dataBytes, 64 + dataBytes.length);
    wordsToBytesInto(innerHashWords, HMAC_INNER_BUF);
    return sha256FromState(pre.outerState, HMAC_INNER_BUF, 64 + 32);
  }

  function hmacSha256Bytes(keyBytes, dataBytes) {
    var pre = createHmacPrecomputed(keyBytes);
    return wordsToBytes(hmacWithPrecomputedWords(pre, dataBytes));
  }

  function pbkdf2Sha256(passwordBytes, saltBytes, iterations, dkLen) {
    var pre = createHmacPrecomputed(passwordBytes);
    var blocks = Math.ceil(dkLen / 32);
    var out = [];
    var blockIdx, i, j, saltAndIdx, uWords, tWords;

    for (blockIdx = 1; blockIdx <= blocks; blockIdx++) {
      saltAndIdx = saltBytes.slice(0);
      saltAndIdx.push(
        (blockIdx >>> 24) & 0xff,
        (blockIdx >>> 16) & 0xff,
        (blockIdx >>> 8) & 0xff,
        blockIdx & 0xff
      );
      uWords = hmacWithPrecomputedWords(pre, saltAndIdx);
      tWords = uWords.slice(0);

      var uBytesScratch = new Array(32);
      for (i = 1; i < iterations; i++) {
        wordsToBytesInto(uWords, uBytesScratch);
        uWords = hmacWithPrecomputedWords(pre, uBytesScratch);
        for (j = 0; j < 8; j++) {
          tWords[j] ^= uWords[j];
        }
      }
      var blockBytes = wordsToBytes(tWords);
      for (j = 0; j < 32 && out.length < dkLen; j++) {
        out.push(blockBytes[j]);
      }
    }
    return out;
  }

  /* AES-256-CBC Decryption */
  var SBOX = new Array(256);
  var INV_SBOX = new Array(256);
  var RCON = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
  var MUL9 = new Array(256);
  var MUL11 = new Array(256);
  var MUL13 = new Array(256);
  var MUL14 = new Array(256);

  (function initAesTables() {
    var p = 1, q = 1, xformed, i;
    function rotl8(x, shift) {
      return ((x << shift) | (x >>> (8 - shift))) & 0xff;
    }
    function xtime(x) {
      return ((x << 1) ^ ((x & 0x80) ? 0x1b : 0)) & 0xff;
    }
    function gfMul(a, b) {
      var res = 0;
      var k;
      for (k = 0; k < 8; k++) {
        if (b & 1) res ^= a;
        a = xtime(a);
        b >>>= 1;
      }
      return res;
    }
    do {
      p = p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0);
      p &= 0xff;
      q ^= q << 1;
      q ^= q << 2;
      q ^= q << 4;
      q ^= q & 0x80 ? 0x09 : 0;
      q &= 0xff;
      xformed = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63;
      SBOX[p] = xformed;
      INV_SBOX[xformed] = p;
    } while (p !== 1);
    SBOX[0] = 0x63;
    INV_SBOX[0x63] = 0;

    for (i = 0; i < 256; i++) {
      MUL9[i] = gfMul(i, 9);
      MUL11[i] = gfMul(i, 11);
      MUL13[i] = gfMul(i, 13);
      MUL14[i] = gfMul(i, 14);
    }
  })();

  function expandKey256(keyBytes) {
    var w = new Array(240);
    var i, t0, t1, t2, t3, tmp;
    for (i = 0; i < 32; i++) w[i] = keyBytes[i] & 0xff;
    for (i = 32; i < 240; i += 4) {
      t0 = w[i - 4];
      t1 = w[i - 3];
      t2 = w[i - 2];
      t3 = w[i - 1];
      if (i % 32 === 0) {
        tmp = t0;
        t0 = SBOX[t1] ^ RCON[i / 32];
        t1 = SBOX[t2];
        t2 = SBOX[t3];
        t3 = SBOX[tmp];
      } else if (i % 32 === 16) {
        t0 = SBOX[t0];
        t1 = SBOX[t1];
        t2 = SBOX[t2];
        t3 = SBOX[t3];
      }
      w[i] = w[i - 32] ^ t0;
      w[i + 1] = w[i - 31] ^ t1;
      w[i + 2] = w[i - 30] ^ t2;
      w[i + 3] = w[i - 29] ^ t3;
    }
    return w;
  }

  function aesDecryptBlock(s, roundKeys) {
    var r, i, rkOffset, a0, a1, a2, a3, t;
    var tmp = new Array(16);

    for (i = 0; i < 16; i++) s[i] ^= roundKeys[224 + i];

    for (r = 13; r >= 1; r--) {
      /* InvShiftRows + InvSubBytes */
      tmp[0] = INV_SBOX[s[0]];
      tmp[4] = INV_SBOX[s[4]];
      tmp[8] = INV_SBOX[s[8]];
      tmp[12] = INV_SBOX[s[12]];

      tmp[1] = INV_SBOX[s[13]];
      tmp[5] = INV_SBOX[s[1]];
      tmp[9] = INV_SBOX[s[5]];
      tmp[13] = INV_SBOX[s[9]];

      tmp[2] = INV_SBOX[s[10]];
      tmp[6] = INV_SBOX[s[14]];
      tmp[10] = INV_SBOX[s[2]];
      tmp[14] = INV_SBOX[s[6]];

      tmp[3] = INV_SBOX[s[7]];
      tmp[7] = INV_SBOX[s[11]];
      tmp[11] = INV_SBOX[s[15]];
      tmp[15] = INV_SBOX[s[3]];

      rkOffset = r * 16;
      for (i = 0; i < 16; i++) {
        s[i] = tmp[i] ^ roundKeys[rkOffset + i];
      }

      /* InvMixColumns */
      for (i = 0; i < 16; i += 4) {
        a0 = s[i];
        a1 = s[i + 1];
        a2 = s[i + 2];
        a3 = s[i + 3];
        s[i] = MUL14[a0] ^ MUL11[a1] ^ MUL13[a2] ^ MUL9[a3];
        s[i + 1] = MUL9[a0] ^ MUL14[a1] ^ MUL11[a2] ^ MUL13[a3];
        s[i + 2] = MUL13[a0] ^ MUL9[a1] ^ MUL14[a2] ^ MUL11[a3];
        s[i + 3] = MUL11[a0] ^ MUL13[a1] ^ MUL9[a2] ^ MUL14[a3];
      }
    }

    /* Final round: InvShiftRows + InvSubBytes + AddRoundKey(0) */
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;

    for (i = 0; i < 16; i++) {
      s[i] = INV_SBOX[s[i]] ^ roundKeys[i];
    }
  }

  function aes256CbcDecrypt(keyBytes, ivBytes, ctBytes) {
    if (ctBytes.length === 0 || ctBytes.length % 16 !== 0) {
      throw new Error('INVALID_MAC_OR_PASSWORD');
    }
    var roundKeys = expandKey256(keyBytes);
    var out = new Array(ctBytes.length);
    var prev = ivBytes.slice(0, 16);
    var block = new Array(16);
    var nextPrev;
    var off, i;

    for (off = 0; off < ctBytes.length; off += 16) {
      nextPrev = new Array(16);
      for (i = 0; i < 16; i++) {
        block[i] = ctBytes[off + i];
        nextPrev[i] = block[i];
      }
      aesDecryptBlock(block, roundKeys);
      for (i = 0; i < 16; i++) {
        out[off + i] = block[i] ^ prev[i];
      }
      prev = nextPrev;
    }

    var padLen = out[out.length - 1];
    if (padLen < 1 || padLen > 16 || padLen > out.length) {
      throw new Error('INVALID_MAC_OR_PASSWORD');
    }
    var badPad = 0;
    for (i = 0; i < padLen; i++) {
      badPad |= out[out.length - 1 - i] ^ padLen;
    }
    if (badPad !== 0) {
      throw new Error('INVALID_MAC_OR_PASSWORD');
    }
    return out.slice(0, out.length - padLen);
  }

  function decryptLauncherPayload(envelope, password) {
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      envelope.v !== 1 ||
      typeof envelope.iter !== 'number' ||
      !isFinite(envelope.iter) ||
      Math.floor(envelope.iter) !== envelope.iter ||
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

    var saltBytes = hexToBytes(envelope.saltHex);
    var ivBytes = hexToBytes(envelope.ivHex);
    var ctBytes = hexToBytes(envelope.ctHex);
    var expectedMac = hexToBytes(envelope.macHex);
    var passBytes = utf8ToBytes(password);

    var derived = pbkdf2Sha256(passBytes, saltBytes, envelope.iter, 64);
    var aesKey = derived.slice(0, 32);
    var macKey = derived.slice(32, 64);

    var macMsg =
      String(envelope.v) +
      ':' +
      String(envelope.iter) +
      ':' +
      envelope.saltHex.toLowerCase() +
      ':' +
      envelope.ivHex.toLowerCase() +
      ':' +
      envelope.ctHex.toLowerCase();

    var actualMac = hmacSha256Bytes(macKey, utf8ToBytes(macMsg));
    var diff = 0;
    var i;
    for (i = 0; i < 32; i++) {
      diff |= actualMac[i] ^ expectedMac[i];
    }
    if (diff !== 0) {
      throw new Error('INVALID_MAC_OR_PASSWORD');
    }

    var ptBytes = aes256CbcDecrypt(aesKey, ivBytes, ctBytes);
    try {
      return JSON.parse(bytesToUtf8(ptBytes));
    } catch (_e) {
      throw new Error('INVALID_MAC_OR_PASSWORD');
    }
  }

  global.IPad4Crypto = {
    decryptLauncherPayload: decryptLauncherPayload,
    sha256Hex: sha256Hex,
    utf8ToBytes: utf8ToBytes,
    bytesToUtf8: bytesToUtf8
  };
})(typeof window !== 'undefined' ? window : this);
