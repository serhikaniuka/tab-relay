'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { htmlToText } = require('../src/pagetext');
const { openDb } = require('../src/db');
const { startServer } = require('./helpers');

test('htmlToText keeps the readable text, one block per line', () => {
  const html = `<html><head><title>T</title><style>p{color:red}</style><script>var x = "<p>no</p>";</script></head>
    <body><nav><a href="/">Home</a> <a href="/x">Menu</a></nav>
    <h1>Smart  glasses</h1><p>First&nbsp;paragraph &amp; more &#8212; done.</p>
    <div>Line<br>break</div><ul><li>one</li><li>two</li></ul>
    <p>repeat</p><p>repeat</p><!-- <p>comment</p> -->
    <svg><text>svg text</text></svg><button>Subscribe</button>
    <footer>© footer links</footer></body></html>`;
  assert.equal(htmlToText(html), 'Smart glasses\nFirst paragraph & more — done.\nLine\nbreak\none\ntwo\nrepeat');
});

test('htmlToText caps the length', () => {
  assert.equal(htmlToText(`<p>${'a'.repeat(50)}</p>`, 10), 'a'.repeat(10));
});

test('copies saved before text extraction get their text in the background', async () => {
  const offlineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-relay-text-'));
  const db = openDb(':memory:');
  const mhtml = [
    'Content-Type: multipart/related; boundary="B"', '', '--B', 'Content-Type: text/html; charset=utf-8',
    'Content-Location: https://old/page', '', '<html><body><p>Old page text, ąę</p></body></html>', '--B--', '',
  ].join('\r\n');
  fs.writeFileSync(path.join(offlineDir, 'old.mhtml'), mhtml);
  fs.writeFileSync(path.join(offlineDir, 'broken.mhtml'), 'not an archive');
  const ins = db.prepare(`INSERT INTO offline_pages (client_id, url, title, file, size, created_at) VALUES ('c', ?, 'T', ?, 1, 1)`);
  const oldId = Number(ins.run('https://old/page', 'old.mhtml').lastInsertRowid);
  const brokenId = Number(ins.run('https://broken/', 'broken.mhtml').lastInsertRowid);

  const srv = await startServer({ db, offlineDir, metaFetch: false });
  try {
    await srv.app.locals.textBackfill;
    const t = await (await srv.fetch(`${srv.base}/api/offline/${oldId}/text`)).json();
    assert.equal(t.text, 'Old page text, ąę');
    assert.equal(t.chars, 'Old page text, ąę'.length);
    const b = await (await srv.fetch(`${srv.base}/api/offline/${brokenId}/text`)).json();
    assert.equal(b.chars, 0, 'an unreadable copy is marked, not retried forever');
  } finally {
    await srv.close();
    fs.rmSync(offlineDir, { recursive: true, force: true });
  }
});
