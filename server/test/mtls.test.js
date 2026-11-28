'use strict';
// Mutual-TLS mode end to end at the HTTP level: builds a PKI with the real pki/*.sh scripts in a temp
// dir, runs the app behind createHttpsServer and talks to it with various client certificates.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { readTlsDir, createIdentify, createHttpsServer } = require('../src/mtls');

const PKI_SCRIPTS = path.join(__dirname, '..', '..', 'pki');
const haveOpenssl3 = (() => {
  try { return /^OpenSSL 3/.test(execFileSync('openssl', ['version'], { encoding: 'utf8' })); } catch (e) { return false; }
})();
const skip = haveOpenssl3 ? false : 'needs OpenSSL 3 on PATH';

let tmp, pki, otherPki, server, port, offlineDir;

function pkiRun(dir, script, ...args) {
  execFileSync('bash', [path.join(PKI_SCRIPTS, script), ...args], {
    env: { ...process.env, TAB_RELAY_PKI_DIR: dir }, stdio: 'pipe',
  });
}
const read = (...p) => fs.readFileSync(path.join(...p));
const client = (dir, name) => ({ key: read(dir, 'clients', name, 'client.key'), cert: read(dir, 'clients', name, 'client-chain.pem') });

// HTTPS request to the test server; checks the server cert against our root as host "tab-relay".
function req(method, urlPath, { creds, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request({
      host: '127.0.0.1', port, path: urlPath, method, servername: 'tab-relay',
      ca: read(pki, 'root', 'ca.crt'), ...(creds || {}), agent: false,
      headers: body ? { 'content-type': 'application/json' } : {},
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) { /* text */ }
        resolve({ status: res.statusCode, body: json ?? data });
      });
    });
    r.on('error', reject);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

before(() => {
  if (skip) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-relay-mtls-'));
  pki = path.join(tmp, 'pki');
  otherPki = path.join(tmp, 'other');
  pkiRun(pki, '01-make-root-ca.sh');
  pkiRun(pki, '02-make-server-cert.sh');
  pkiRun(pki, '03-make-client-ca.sh');
  pkiRun(pki, '04-make-client-cert.sh', 'alice');
  pkiRun(pki, '04-make-client-cert.sh', 'bob');
  pkiRun(pki, '04-make-client-cert.sh', 'carol');
  // A CSR made elsewhere and approved by the client CA; it asks for a different name, which is ignored.
  const ext = path.join(tmp, 'ext');
  fs.mkdirSync(ext);
  execFileSync('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', path.join(ext, 'dave.key'), '-out', path.join(ext, 'dave.csr'), '-subj', '/CN=admin'], { stdio: 'pipe' });
  pkiRun(pki, '04-make-client-cert.sh', 'dave', '--csr', path.join(ext, 'dave.csr'));
  // An unrelated PKI: its client certs must not get in.
  pkiRun(otherPki, '01-make-root-ca.sh');
  pkiRun(otherPki, '03-make-client-ca.sh');
  pkiRun(otherPki, '04-make-client-cert.sh', 'alice');
  // A client-auth cert signed directly by our root (bypassing the client CA): TLS accepts the chain,
  // the app must refuse it.
  const rk = path.join(ext, 'rogue.key'); const rc = path.join(ext, 'rogue.csr');
  const extFile = path.join(ext, 'rogue.ext');
  fs.writeFileSync(extFile, '[e]\nextendedKeyUsage = clientAuth\nbasicConstraints = CA:FALSE\n');
  execFileSync('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', rk, '-out', rc, '-subj', '/CN=rogue'], { stdio: 'pipe' });
  execFileSync('openssl', ['x509', '-req', '-in', rc, '-CA', path.join(pki, 'root', 'ca.crt'), '-CAkey', path.join(pki, 'root', 'ca.key'),
    '-days', '1', '-out', path.join(ext, 'rogue.crt'), '-extfile', extFile, '-extensions', 'e'], { stdio: 'pipe' });
});

before(async () => {
  if (skip) return;
  offlineDir = path.join(tmp, 'offline');
  const tls = readTlsDir(path.join(pki, 'deploy'));
  const app = createApp({ db: openDb(':memory:'), identify: createIdentify(tls), offlineDir, metaFetch: false });
  server = createHttpsServer(app, tls).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;
});

after(() => {
  if (server) server.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('scripts produce a verifiable chain and an importable bundle', { skip }, () => {
  for (const f of ['server.crt', 'server.key', 'clients-ca.pem', 'revoked.txt']) assert.ok(fs.existsSync(path.join(pki, 'deploy', f)), f);
  assert.ok(fs.existsSync(path.join(pki, 'clients', 'alice', 'client.p12')));
  assert.ok(!fs.existsSync(path.join(pki, 'clients', 'dave', 'client.key')), 'a CSR-approved cert has no key here');
  const mode = fs.statSync(path.join(pki, 'root', 'ca.key')).mode & 0o777;
  assert.equal(mode, 0o600);
  // Re-running a step without FORCE=1 must not overwrite keys.
  assert.throws(() => pkiRun(pki, '01-make-root-ca.sh'));
});

test('a client cert from the client CA is accepted and named', { skip }, async () => {
  const r = await req('GET', '/api/whoami', { creds: client(pki, 'alice') });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { auth: 'mtls', name: 'alice' });
  assert.equal((await req('GET', '/', { creds: client(pki, 'alice') })).status, 200);
  assert.equal((await req('GET', '/api/tree', { creds: client(pki, 'alice') })).status, 200);
});

test('an approved CSR gets the name given by the CA, not the one it asked for', { skip }, async () => {
  const creds = { key: read(tmp, 'ext', 'dave.key'), cert: read(pki, 'clients', 'dave', 'client-chain.pem') };
  assert.deepEqual((await req('GET', '/api/whoami', { creds })).body, { auth: 'mtls', name: 'dave' });
});

test('no cert, a foreign PKI cert or a self-signed cert cannot connect', { skip }, async () => {
  await assert.rejects(req('GET', '/api/health'));
  await assert.rejects(req('GET', '/', {}));
  await assert.rejects(req('GET', '/api/whoami', { creds: client(otherPki, 'alice') }));
  await assert.rejects(req('GET', '/api/whoami', { creds: { key: read(otherPki, 'root', 'ca.key'), cert: read(otherPki, 'root', 'ca.crt') } }));
});

test('a cert signed by the root but not by the client CA is refused', { skip }, async () => {
  const creds = { key: read(tmp, 'ext', 'rogue.key'), cert: read(tmp, 'ext', 'rogue.crt') };
  const r = await req('GET', '/api/tree', { creds });
  assert.equal(r.status, 403);
  assert.match(r.body, /client CA/);
  // The server's own cert (serverAuth only, signed by the root) is no client credential either.
  await req('GET', '/api/tree', { creds: { key: read(pki, 'server', 'server.key'), cert: read(pki, 'server', 'server.crt') } })
    .then((x) => assert.equal(x.status, 403), () => { /* refused by TLS: also fine */ });
});

test('an extension client id belongs to the cert that first pushed it', { skip }, async () => {
  const alice = client(pki, 'alice'); const bob = client(pki, 'bob');
  const state = { machine: 'Mac', profile: { email: '' }, windows: [{ id: 1, tabs: [{ id: 5, url: 'https://example.com/' }] }] };
  assert.equal((await req('POST', '/api/clients/c-alice/state', { creds: alice, body: state })).status, 200);
  const tree = await req('GET', '/api/tree', { creds: bob });
  assert.equal(tree.body.clients.find((c) => c.id === 'c-alice').certName, 'alice');

  let r = await req('POST', '/api/clients/c-alice/state', { creds: bob, body: state });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /belongs to certificate "alice"/);
  assert.equal((await req('GET', '/api/clients/c-alice/commands', { creds: bob })).status, 403);

  // Any authorized browser may queue commands (that's the web UI); only the owner may take and ack them.
  r = await req('POST', '/api/commands', { creds: bob, body: { clientId: 'c-alice', type: 'open', urls: ['https://example.org/'] } });
  assert.equal(r.status, 201);
  const cmds = await req('GET', '/api/clients/c-alice/commands', { creds: alice });
  assert.equal(cmds.status, 200);
  const id = cmds.body.commands[0].id;
  assert.equal((await req('POST', `/api/commands/${id}/ack`, { creds: bob, body: { ok: true } })).status, 403);
  assert.equal((await req('POST', `/api/commands/${id}/ack`, { creds: alice, body: { ok: true } })).status, 200);
});

test('a revoked cert is refused within seconds, without a restart', { skip }, async () => {
  const carol = client(pki, 'carol');
  assert.equal((await req('GET', '/api/whoami', { creds: carol })).status, 200);
  pkiRun(pki, 'revoke-client-cert.sh', 'carol');
  await new Promise((r) => setTimeout(r, 2100));
  const r = await req('GET', '/api/whoami', { creds: carol });
  assert.equal(r.status, 403);
  assert.match(r.body, /revoked/);
  assert.equal((await req('GET', '/api/whoami', { creds: client(pki, 'alice') })).status, 200);
});
