'use strict';

const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');

const TARGET_PATTERNS = [
  { slug: 'isrg-root-x1', match: 'CN=ISRG Root X1' },
  { slug: 'isrg-root-x2', match: 'CN=ISRG Root X2' },
  { slug: 'usertrust-rsa', match: 'CN=USERTrust RSA Certification Authority' },
  { slug: 'usertrust-ecc', match: 'CN=USERTrust ECC Certification Authority' },
  { slug: 'sectigo-root-e46', match: 'CN=Sectigo Public Server Authentication Root E46' },
  { slug: 'sectigo-root-r46', match: 'CN=Sectigo Public Server Authentication Root R46' },
  { slug: 'comodo-rsa', match: 'CN=COMODO RSA Certification Authority' },
  { slug: 'comodo-ecc', match: 'CN=COMODO ECC Certification Authority' },
  { slug: 'digicert-global-root-g2', match: 'CN=DigiCert Global Root G2' },
  { slug: 'digicert-global-root-g3', match: 'CN=DigiCert Global Root G3' },
  { slug: 'digicert-tls-ecc-g5', match: 'CN=DigiCert TLS ECC P384 Root G5' },
  { slug: 'digicert-tls-rsa-g5', match: 'CN=DigiCert TLS RSA4096 Root G5' },
  { slug: 'gts-root-r1', match: 'CN=GTS Root R1' },
  { slug: 'gts-root-r3', match: 'CN=GTS Root R3' },
  { slug: 'gts-root-r4', match: 'CN=GTS Root R4' },
  { slug: 'globalsign-root-r3', match: 'OU=GlobalSign Root CA - R3' },
  { slug: 'globalsign-ecc-root-r4', match: 'OU=GlobalSign ECC Root CA - R4' },
  { slug: 'globalsign-ecc-root-r5', match: 'OU=GlobalSign ECC Root CA - R5' },
  { slug: 'globalsign-root-r46', match: 'CN=GlobalSign Root R46' },
  { slug: 'globalsign-root-e46', match: 'CN=GlobalSign Root E46' }
];

const outDir = path.join(__dirname, '..', 'src', 'certs', 'roots');
fs.mkdirSync(outDir, { recursive: true });

const parsedRoots = tls.rootCertificates.map((pem) => ({
  pem,
  x509: new crypto.X509Certificate(pem)
}));

let written = 0;
for (const target of TARGET_PATTERNS) {
  const found = parsedRoots.find(
    (item) =>
      item.x509.ca &&
      new Date(item.x509.validTo).getUTCFullYear() >= 2028 &&
      item.x509.subject.includes(target.match)
  );
  if (!found) {
    throw new Error(`Could not find required root CA in Node Mozilla bundle: ${target.match}`);
  }
  const dest = path.join(outDir, `${target.slug}.pem`);
  fs.writeFileSync(dest, found.pem.trim() + '\n', 'utf8');
  written++;
  console.log(`Saved ${target.slug}.pem (${found.x509.subject.replace(/\n/g, ', ')} | validTo=${found.x509.validTo})`);
}

console.log(`Done: exported ${written} verified Root CA certificates.`);
