# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Tab Relay moves Chrome tabs between machines and profiles, from any network. Three parts:
- `server/`: Node.js (CommonJS) + Express 5 + better-sqlite3. It also serves the static web UI from `server/public/`.
- `extension/`: Chrome MV3 extension (plain JS, no build step), one instance per Chrome profile.
- `server/public/`: vanilla-JS web UI (no framework, no bundler).

## Security requirement (non-negotiable)

Only secure, authenticated protocols are allowed. Every connection to the server is HTTPS with mutual TLS: a client certificate issued by the Tab Relay client CA. Browsers and agents reach the server only through an SSH tunnel to its loopback port.
- There is **no** plain-HTTP mode, bearer token, password, query-string credential, unauthenticated route (not even `/api/health` or the static UI) or "trusted LAN" exception. Don't add any, even for tests or debugging.
- The server must refuse to start without `TAB_RELAY_TLS_DIR`. The extension must accept only `https://` server URLs.
- Tests and `scripts/e2e.js` run over real mutual TLS with a throwaway PKI. Keep them that way instead of adding a test-only auth bypass.

`README.md` is the user doc and has the full API table. `SUMMARY.md` is a per-phase changelog. `TASK*.md` / `run*.sh` are the task prompts and runner scripts used to build each phase.

## Commands

```bash
cd server && npm install
npm start                                   # https://127.0.0.1:8643; needs TAB_RELAY_TLS_DIR (in server/.env)
npm test                                    # node --test test/*.test.js
node --test test/api.test.js                # one test file
node --test --test-name-pattern="archive" test/*.test.js   # tests matching a name

./run-server.sh                             # (re)start the server in tmux session "tab-relay-server"

pki/01-make-root-ca.sh … pki/04-make-client-cert.sh <name>   # PKI → ~/.tab-relay-pki (deploy/ = server's TLS dir)
```

The tests need OpenSSL 3 on `PATH`. `test/helpers.js` builds a throwaway PKI with the real `pki/*.sh` scripts, once per test file. Its `startServer()` runs `createApp` behind `createHttpsServer`, exactly as in production, and its fetch presents the "tester" client cert (`creds: null` sends none).

End-to-end test (not part of `npm test`). It runs two headless Chromium profiles with the real extension against a throwaway mTLS server on port 8799. Each profile has its own client cert through Playwright's `clientCertificates`. Playwright doesn't apply those to the extension's service worker, so the script routes the worker's requests through `ctx.route` + `route.fetch`:

```bash
npm i --no-save playwright-core && npx playwright-core install chromium
CHROME=/path/to/chromium node scripts/e2e.js        # optional: E2E_REAL_URL=https://…
```

There is no linter or build step. The extension is loaded unpacked from `extension/`.

## Architecture

**Pull-based command queue.** The server never contacts the extension. The extension pushes its full state (`POST /api/clients/:id/state`) on tab events (1 s debounce) and every 10 s, and polls `GET /api/clients/:id/commands` every 3 s. A `chrome.alarms` tick every 30 s restarts the loop if the MV3 service worker was suspended. A client is "online" if seen in the last 30 s (`ONLINE_MS`).

**Command lifecycle** (`server/src/app.js`, the `commands` table in `db.js`): `pending → delivered → done | failed | cancelled`. A delivered command that isn't acked within `REDELIVER_MS` (60 s) is re-sent, and the extension dedupes by remembering executed command ids. Commands can depend on another command (`depends_on`, often on a *different* client):
- `dep_mode = 'success'`: released only when the dependency is `done`, and cancelled if it fails. Used for a move: the close on the source waits for the open on the target.
- `dep_mode = 'finish'`: released once the dependency ends, whatever the result. Used for archive + offline: the close waits for the capture.

Removing a client cancels or detaches other clients' commands that depend on it. Keep these invariants when adding actions: a source tab must never be closed before its destination is confirmed.

Command types: `open`, `close`, `capture`. UI actions (`/api/actions/*`, `/api/archive/*`) are translated into these commands server-side.

**Offline copies.** The extension captures with `chrome.pageCapture.saveAsMHTML` and streams the raw body to `POST /api/clients/:id/offline` (capped by `MAX_OFFLINE_MB`). Files go to `server/data/offline/` and metadata to SQLite. Chrome won't render MHTML served over http(s), so `server/src/mhtml.js` unpacks the archive and `/api/offline/:id/view` serves the HTML, with its parts at `/res/:n`. The view is sandboxed by CSP (`script-src 'none'`).
- **Archive + offline** puts `closeEach` in the capture payload: the extension closes each tab right after its upload. The `close` command (`dep_mode = 'finish'`) only catches failed captures.
- **Uploads keep a capture alive:** each upload pushes back the capture's `delivered_at`. If the command is re-sent anyway (the MV3 worker was killed), `commandPayload()` lists only the tabs without a copy uploaded since the command was created, so the capture resumes instead of starting over.
- **Text for search:** each copy's plain text goes to `page_text` (`src/pagetext.js`), keyed by `offline_id`, `ON DELETE CASCADE`. `backfillText()` fills it for older copies at startup, one per tick.

**Page descriptions** (`page_meta` table, keyed by URL):
1. The extension reads them via `chrome.scripting.executeScript` and sends them with the state push. These always win.
2. Otherwise `server/src/meta.js` (`MetaFetcher`) fetches the page itself, with a delay, a rate limit and a queue.
3. MHTML uploads can also fill a missing description.

`meta.js` is deliberately SSRF/LAN-safe: it checks every resolved address and redirect hop against private and reserved ranges and connects to the address it checked. Don't weaken this. `TAB_RELAY_META_FETCH=0` turns the fetcher off.

**Auth: mutual TLS only** (`server/src/mtls.js`).
- `createHttpsServer` uses `requestCert` and `rejectUnauthorized`, so a connection without a valid chain fails the handshake.
- `createApp` requires `identify` (from `createIdentify`). Its middleware runs before everything else, the static UI and `/api/health` included. It requires that:
  - the cert's immediate issuer is the client CA, not the root;
  - the cert has the clientAuth EKU;
  - its serial isn't in `revoked.txt`, which is re-read every 2 s.
- `req.identity.name` is the cert's CN. `clients.cert_name` binds an extension client id to the cert that first pushed it (`checkOwner` in `app.js`), on the state, commands, ack and offline-upload routes.
- The extension must fetch with `credentials: 'include'`, or Chrome won't send the client certificate. CORS reflects only `chrome-extension://` origins.

**Server structure.** `index.js` loads `.env`, reads `TAB_RELAY_TLS_DIR` (and exits without it), and listens on HTTPS. `createApp` in `app.js` holds all routes and the prepared statements. New server logic should stay reachable through `createApp`, so tests can drive it through `test/helpers.js`.

## Conventions from previous phases

- Never write PKI material (keys, `.p12`) into the repo. The scripts default to `~/.tab-relay-pki`.
- If you change the extension, bump `version` in `extension/manifest.json` (currently 0.5.x), and note in `SUMMARY.md` whether users must reload the extension or only refresh the page.
- After server code changes, restart the running server with `./run-server.sh`. Static UI changes only need a page refresh.
- Append a short note on each change to `SUMMARY.md`, and update `scripts/e2e.js` when UI behaviour or layout changes (it checks the table layout, e.g. single-line rows and 25/25/50 column widths).
- The README has an abbreviated Ukrainian section ("Українською"). Keep it in step with user-facing changes.
