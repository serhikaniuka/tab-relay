# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Tab Relay moves Chrome tabs between machines and profiles over a LAN. Three parts:
- `server/`: Node.js (CommonJS) + Express 5 + better-sqlite3. It also serves the static web UI from `server/public/`.
- `extension/`: Chrome MV3 extension (plain JS, no build step), one instance per Chrome profile.
- `server/public/`: vanilla-JS web UI (no framework, no bundler).

`README.md` is the user doc and has the full API table. `SUMMARY.md` is a per-phase changelog. `TASK*.md` / `run*.sh` are the task prompts and runner scripts used to build each phase.

## Commands

```bash
cd server && npm install
npm start                                   # listens on 0.0.0.0:8787; creates server/.env with TAB_RELAY_TOKEN on first run
npm test                                    # node --test test/*.test.js
node --test test/api.test.js                # one test file
node --test --test-name-pattern="archive" test/*.test.js   # tests matching a name

./run-server.sh                             # (re)start the server in tmux session "tab-relay-server"
```

End-to-end test (not part of `npm test`; runs two headless Chromium profiles with the real extension against a throwaway server on port 8799):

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

**Page descriptions** (`page_meta` table, keyed by URL):
1. The extension reads them via `chrome.scripting.executeScript` and sends them with the state push. These always win.
2. Otherwise `server/src/meta.js` (`MetaFetcher`) fetches the page itself, with a delay, a rate limit and a queue.
3. MHTML uploads can also fill a missing description.

`meta.js` is deliberately SSRF/LAN-safe: it checks every resolved address and redirect hop against private and reserved ranges and connects to the address it checked. Don't weaken this. `TAB_RELAY_META_FETCH=0` turns the fetcher off.

**Auth.** Every `/api/*` route except `/api/health` requires `Authorization: Bearer <token>`. Only the offline-copy GET routes (`/api/offline/:id/view|raw|download|res/:n`) also accept `?token=`, because the browser opens them directly. Tests assert this, so don't add `?token=` to other routes.

**Server structure.** `index.js` loads `.env`, generates the token and starts listening. `createApp(db, opts)` in `app.js` holds all routes and the prepared statements. Tests build an app with a temp DB through `openDb` + `createApp` and no network listener, so new server logic should stay reachable through `createApp`.

## Conventions from previous phases

- If you change the extension, bump `version` in `extension/manifest.json` (currently 0.3.x), and note in `SUMMARY.md` whether users must reload the extension or only refresh the page.
- After server code changes, restart the running server with `./run-server.sh`. Static UI changes only need a page refresh.
- Append a short note on each change to `SUMMARY.md`, and update `scripts/e2e.js` when UI behaviour or layout changes (it checks the table layout, e.g. single-line rows and 25/25/50 column widths).
- The README has an abbreviated Ukrainian section ("Українською"). Keep it in step with user-facing changes.
