'use strict';
/* Vygeneruje self-signed certifikát pro localhost do data/tls (vyžaduje OpenSSL, např. z Git for Windows). */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'data', 'tls');
fs.mkdirSync(dir, { recursive: true });
try {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '365',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'
  ], { stdio: 'inherit' });
  console.log('Certifikát uložen do ' + dir);
} catch (e) {
  console.error('OpenSSL není k dispozici. Nastavte TLS_CERT a TLS_KEY na vlastní certifikát.');
  process.exit(1);
}
