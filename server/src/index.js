'use strict';
const fs = require('fs');
const path = require('path');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { readTlsDir, createIdentify, createHttpsServer } = require('./mtls');

const ROOT = path.join(__dirname, '..');
const ENV_FILE = process.env.TAB_RELAY_ENV || path.join(ROOT, '.env');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

const fileEnv = loadEnv(ENV_FILE);
const conf = (k) => process.env[k] || fileEnv[k];

// Only HTTPS with client certificates (mutual TLS) is supported: there is no plain-HTTP or token mode.
const tlsDir = conf('TAB_RELAY_TLS_DIR');
if (!tlsDir) {
  console.error('TAB_RELAY_TLS_DIR is not set. Tab Relay only runs with mutual TLS: create the certificates with');
  console.error('pki/01…04-*.sh, copy ~/.tab-relay-pki/deploy/ to the server and set TAB_RELAY_TLS_DIR in server/.env.');
  process.exit(1);
}
const tls = readTlsDir(path.resolve(ROOT, tlsDir));

// Loopback by default: browsers come in through an SSH tunnel (see README).
const host = conf('HOST') || '127.0.0.1';
const port = Number(conf('PORT') || 8643);
const dbFile = process.env.TAB_RELAY_DB || fileEnv.TAB_RELAY_DB || path.join(ROOT, 'data', 'tab-relay.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const offlineDir = process.env.TAB_RELAY_OFFLINE_DIR || fileEnv.TAB_RELAY_OFFLINE_DIR || path.join(ROOT, 'data', 'offline');
const maxOfflineMb = Number(process.env.MAX_OFFLINE_MB || fileEnv.MAX_OFFLINE_MB || 200);

const db = openDb(dbFile);
// Server-side page description fetch (fallback for tabs the extension couldn't read). Public hosts only.
const metaFetch = (process.env.TAB_RELAY_META_FETCH || fileEnv.TAB_RELAY_META_FETCH) === '0' ? false : {};
const app = createApp({ db, identify: createIdentify(tls), offlineDir, maxOfflineBytes: maxOfflineMb * 1024 * 1024, metaFetch });

const server = createHttpsServer(app, tls);
server.listen(port, host, () => {
  console.log(`Tab Relay server listening on https://${host}:${port}`);
  console.log(`Database: ${dbFile}`);
  console.log(`Offline copies: ${offlineDir} (max ${maxOfflineMb} MB each)`);
  console.log(`Mutual TLS: certificates from ${path.resolve(ROOT, tlsDir)}; only client certs issued by the client CA are accepted`);
});

// Longer than browsers' idle-socket reuse window, so a reused keep-alive socket isn't closed mid-upload.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { db.close(); process.exit(0); });
}
