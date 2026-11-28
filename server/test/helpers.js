'use strict';
// Test helpers: a throwaway PKI built once per test process with the real pki/*.sh scripts (needs
// OpenSSL 3), a server started exactly as in production (HTTPS + client certificates), and a small
// fetch-like client that presents a client certificate.
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');
const { createApp } = require('../src/app');
const { readTlsDir, createIdentify, createHttpsServer } = require('../src/mtls');

const PKI_SCRIPTS = path.join(__dirname, '..', '..', 'pki');

function pkiRun(dir, script, ...args) {
  execFileSync('bash', [path.join(PKI_SCRIPTS, script), ...args], {
    env: { ...process.env, TAB_RELAY_PKI_DIR: dir }, stdio: 'pipe',
  });
}

let cached = null;
// {dir, tls, ca, creds(name)} with client certs "tester" and "other".
function testPki() {
  if (cached) return cached;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-relay-pki-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  pkiRun(dir, '01-make-root-ca.sh');
  pkiRun(dir, '02-make-server-cert.sh');
  pkiRun(dir, '03-make-client-ca.sh');
  pkiRun(dir, '04-make-client-cert.sh', 'tester');
  pkiRun(dir, '04-make-client-cert.sh', 'other');
  const read = (...p) => fs.readFileSync(path.join(dir, ...p));
  cached = {
    dir,
    tls: readTlsDir(path.join(dir, 'deploy')),
    ca: read('root', 'ca.crt'),
    creds: (name) => ({ key: read('clients', name, 'client.key'), cert: read('clients', name, 'client-chain.pem') }),
  };
  return cached;
}

// fetch()-like HTTPS request. opts.creds: {key, cert} of a client certificate, or null for none.
function tlsFetch(url, { method = 'GET', headers = {}, body, creds, ca } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request(url, { method, headers, ca, agent: false, ...(creds || {}) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: { get: (k) => res.headers[k.toLowerCase()] ?? null },
          text: async () => buf.toString('utf8'),
          json: async () => JSON.parse(buf.toString('utf8')),
        });
      });
    });
    r.on('error', reject);
    r.end(body);
  });
}

// Starts createApp(appOpts) behind HTTPS with client certificates on a random loopback port.
async function startServer(appOpts) {
  const pki = testPki();
  const app = createApp({ ...appOpts, identify: createIdentify(pki.tls) });
  const server = createHttpsServer(app, pki.tls).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `https://127.0.0.1:${server.address().port}`;
  const tester = pki.creds('tester');
  return {
    app,
    base,
    pki,
    // Default credential: the "tester" client cert. Pass {creds: null} to send none.
    fetch: (url, opts = {}) => tlsFetch(url, { ca: pki.ca, ...opts, creds: opts.creds === undefined ? tester : opts.creds }),
    close: () => new Promise((r) => server.close(r)),
  };
}

module.exports = { testPki, tlsFetch, startServer, pkiRun };
