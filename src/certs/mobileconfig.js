'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REQUIRED_ROOT_FAMILIES = [
  'ISRG Root X1',
  'ISRG Root X2',
  'USERTrust',
  'Sectigo Public Server Authentication Root E46',
  'Sectigo Public Server Authentication Root R46',
  'DigiCert Global Root G2',
  'DigiCert Global Root G3',
  'GTS Root R1',
  'GTS Root R3',
  'GTS Root R4',
  'GlobalSign'
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function deterministicUuid(seed) {
  const hex = crypto.createHash('sha256').update(seed, 'utf8').digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    'a' + hex.slice(17, 20),
    hex.slice(20, 32)
  ]
    .join('-')
    .toUpperCase();
}

function extractCommonName(subject) {
  const cnMatch = subject.match(/CN=([^\n]+)/);
  if (cnMatch) return cnMatch[1].trim();
  const ouMatch = subject.match(/OU=([^\n]+)/);
  if (ouMatch) return ouMatch[1].trim();
  return subject.split('\n')[0].trim();
}

function formatBase64Lines(b64) {
  const lines = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push('        ' + b64.slice(i, i + 64));
  }
  return lines.join('\n');
}

function loadBundledRootCerts(rootsDir = path.join(__dirname, 'roots')) {
  const files = fs
    .readdirSync(rootsDir)
    .filter((f) => f.endsWith('.pem'))
    .sort();

  return files.map((file) => {
    const id = path.basename(file, '.pem');
    const pem = fs.readFileSync(path.join(rootsDir, file), 'utf8');
    const x509 = new crypto.X509Certificate(pem);
    return {
      id,
      commonName: extractCommonName(x509.subject),
      subject: x509.subject,
      validTo: x509.validTo,
      pem,
      derBase64: x509.raw.toString('base64')
    };
  });
}

function generateMobileConfig({
  displayName = 'iPad 4 Modern Web — Chứng chỉ gốc HTTPS mới',
  identifier = 'com.ipad4.cloudbrowser.rootcerts',
  organization = 'iPad 4 Cloud Chrome Hybrid'
} = {}) {
  const certs = loadBundledRootCerts();
  const payloadItems = certs
    .map((cert) => {
      const itemId = `${identifier}.${cert.id}`;
      const uuid = deterministicUuid(itemId + ':' + cert.derBase64.slice(0, 48));
      return [
        '      <dict>',
        '        <key>PayloadCertificateFileName</key>',
        `        <string>${escapeXml(cert.id + '.cer')}</string>`,
        '        <key>PayloadContent</key>',
        '        <data>',
        formatBase64Lines(cert.derBase64),
        '        </data>',
        '        <key>PayloadDescription</key>',
        `        <string>${escapeXml('Chứng chỉ gốc tin cậy: ' + cert.commonName)}</string>`,
        '        <key>PayloadDisplayName</key>',
        `        <string>${escapeXml(cert.commonName)}</string>`,
        '        <key>PayloadIdentifier</key>',
        `        <string>${escapeXml(itemId)}</string>`,
        '        <key>PayloadType</key>',
        '        <string>com.apple.security.root</string>',
        '        <key>PayloadUUID</key>',
        `        <string>${uuid}</string>`,
        '        <key>PayloadVersion</key>',
        '        <integer>1</integer>',
        '      </dict>'
      ].join('\n');
    })
    .join('\n');

  const topUuid = deterministicUuid(identifier + ':bundle:v1');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '  <dict>',
    '    <key>PayloadContent</key>',
    '    <array>',
    payloadItems,
    '    </array>',
    '    <key>PayloadDescription</key>',
    '    <string>Cap nhat chung chi goc HTTPS/TLS 1.2 hien dai (Lets Encrypt, Sectigo, Google Trust Services, DigiCert) giup Safari iOS 8.4.1 tren iPad 4 ket noi Cloud muot ma.</string>',
    '    <key>PayloadDisplayName</key>',
    `    <string>${escapeXml(displayName)}</string>`,
    '    <key>PayloadIdentifier</key>',
    `    <string>${escapeXml(identifier)}</string>`,
    '    <key>PayloadOrganization</key>',
    `    <string>${escapeXml(organization)}</string>`,
    '    <key>PayloadRemovalDisallowed</key>',
    '    <false/>',
    '    <key>PayloadType</key>',
    '    <string>Configuration</string>',
    '    <key>PayloadUUID</key>',
    `    <string>${topUuid}</string>`,
    '    <key>PayloadVersion</key>',
    '    <integer>1</integer>',
    '  </dict>',
    '</plist>',
    ''
  ].join('\n');
}

module.exports = {
  REQUIRED_ROOT_FAMILIES,
  loadBundledRootCerts,
  generateMobileConfig
};
