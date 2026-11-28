'use strict';
/*
 * Mutual-TLS mode. The server presents server.crt and accepts only clients whose certificate chains to
 * the Tab Relay client CA. Files in TAB_RELAY_TLS_DIR (made by pki/*.sh, see pki/common.sh):
 *   server.crt      server cert + root CA (full chain)
 *   server.key
 *   clients-ca.pem  client CA + root CA (verifies client certs)
 *   revoked.txt     optional: revoked client cert serials (hex), one per line, re-read when it changes
 *
 * TLS (requestCert + rejectUnauthorized) drops connections without a valid cert. On top of that,
 * identify() checks, on every request, that the cert was issued by the client CA itself (not, say,
 * a server cert signed by the root), that it allows client auth, and that it isn't revoked.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const CLIENT_AUTH_OID = '1.3.6.1.5.5.7.3.2';
const REVOKED_CHECK_MS = 2000;

function splitPem(text) {
  return text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
}

function readTlsDir(dir) {
  const file = (n) => path.join(dir, n);
  for (const n of ['server.crt', 'server.key', 'clients-ca.pem']) {
    if (!fs.existsSync(file(n))) throw new Error(`TLS: ${file(n)} is missing (see pki/ scripts)`);
  }
  return {
    cert: fs.readFileSync(file('server.crt')),
    key: fs.readFileSync(file('server.key')),
    ca: fs.readFileSync(file('clients-ca.pem')),
    revokedFile: file('revoked.txt'),
  };
}

// Issuers a client cert may have: the CA certs in the bundle that are not self-signed roots.
function clientIssuers(caPem) {
  const fps = new Set();
  for (const pem of splitPem(String(caPem))) {
    const c = new crypto.X509Certificate(pem);
    if (c.ca && !c.checkIssued(c)) fps.add(c.fingerprint256);
  }
  if (!fps.size) throw new Error('TLS: clients-ca.pem must contain the client CA (an intermediate), not only the root');
  return fps;
}

function revokedList(file) {
  let mtime = -1, checked = 0, set = new Set();
  return () => {
    const t = Date.now();
    if (t - checked < REVOKED_CHECK_MS) return set;
    checked = t;
    let m = 0;
    try { m = fs.statSync(file).mtimeMs; } catch (e) { m = 0; }
    if (m !== mtime) {
      mtime = m;
      const text = m ? fs.readFileSync(file, 'utf8') : '';
      set = new Set(text.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim().replace(/:/g, '').toUpperCase()).filter(Boolean));
    }
    return set;
  };
}

// Returns identify(req) -> {name, serial, fingerprint} or {error}.
function createIdentify({ ca, revokedFile }) {
  const issuers = clientIssuers(ca);
  const revoked = revokedFile ? revokedList(revokedFile) : () => new Set();
  return function identify(req) {
    const sock = req.socket;
    if (!sock || typeof sock.getPeerCertificate !== 'function' || !sock.authorized) {
      return { error: 'a valid client certificate is required' };
    }
    const cert = sock.getPeerCertificate(true);
    if (!cert || !cert.subject) return { error: 'a valid client certificate is required' };
    const issuer = cert.issuerCertificate;
    if (!issuer || !issuers.has(issuer.fingerprint256)) return { error: 'certificate not issued by the Tab Relay client CA' };
    if (!(cert.ext_key_usage || []).includes(CLIENT_AUTH_OID)) return { error: 'certificate is not for client authentication' };
    const serial = String(cert.serialNumber || '').toUpperCase();
    if (revoked().has(serial)) return { error: 'certificate revoked' };
    const name = String(cert.subject.CN || '').slice(0, 64);
    if (!name) return { error: 'certificate has no name (CN)' };
    return { name, serial, fingerprint: cert.fingerprint256 };
  };
}

function createHttpsServer(app, tls) {
  return https.createServer({
    cert: tls.cert,
    key: tls.key,
    ca: tls.ca,
    requestCert: true,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
  }, app);
}

module.exports = { readTlsDir, createIdentify, createHttpsServer, clientIssuers };
