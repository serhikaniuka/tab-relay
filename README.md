# Tab Relay

Move Chrome tabs between machines and profiles, from any network.

- **server/** is a small Node.js + SQLite server. It stores every connected Chrome profile's windows and tabs, queues commands for each client (open, close, capture), and keeps the archive, offline page copies and snapshots. It also serves the web UI.
- **extension/** is a Chrome MV3 extension. It pushes the profile's tabs to the server, runs the commands the server queues for it, and uploads pages saved for offline reading.
- **Web UI** (`https://tab-relay:8643/`) shows a tree: machine → Chrome profile (Google account or "not signed in") → window → tabs, with an **Archive** section below it. You can select tabs at any level, or drag them onto another profile, to:
  - move them to another machine
  - open copies there
  - archive them
  - save them for offline reading
  - delete them
  - save and restore snapshots

## Security requirement: only authenticated, encrypted connections

**Tab Relay talks only over HTTPS with mutual TLS (client certificates).** There is no plain-HTTP mode, no shared token and no anonymous route.
- The server refuses to start without its certificates (`TAB_RELAY_TLS_DIR`).
- It listens on loopback only (`127.0.0.1:8643`), and every connection must present a client certificate issued by the Tab Relay client CA. Without one, the TLS handshake fails, so not even the web UI or `/api/health` can be reached.
- Browsers and agents reach the server only through an **SSH tunnel**, which is itself authenticated by SSH keys.
- The extension accepts only `https://` server URLs.

Changes must keep it this way: don't add HTTP listeners, tokens, passwords, unauthenticated routes, or "trusted LAN" exceptions.

```
Chrome ── https://tab-relay:8643 ──► 127.0.0.1:8643 (this machine) ══ SSH tunnel ══► 127.0.0.1:8643 on the server
          ("127.0.0.1 tab-relay" in /etc/hosts)                          (SSH keys)          (mutual TLS)
```

## 1. Certificates

The scripts in `pki/` build a small PKI. It is stored in `~/.tab-relay-pki` (or `$TAB_RELAY_PKI_DIR`), mode 700, never inside the repo. They need OpenSSL 3.

```
Tab Relay Root CA ──┬── server cert "tab-relay" (tab-relay, localhost, 127.0.0.1, ::1)
                    └── Tab Relay Client CA ──── one client cert per browser/machine
```

```bash
pki/01-make-root-ca.sh                 # root CA (10 years). Keep root/ca.key offline afterwards.
pki/02-make-server-cert.sh             # server cert (825 days); extra names: DNS:host IP:addr
pki/03-make-client-ca.sh               # intermediate CA that signs client certs (5 years)
pki/04-make-client-cert.sh <name>      # key + cert + client.p12 for one browser (2 years)
pki/04-make-client-cert.sh <name> --csr other.csr   # approve a CSR; the key stays on the other machine
pki/revoke-client-cert.sh <name>       # revoke; copy deploy/revoked.txt to the server
```

The steps refuse to overwrite existing keys unless `FORCE=1` is set. `deploy/` always holds what the server needs.

**Where the private keys live:**
- **CA keys** are kept offline, in the EarBridge vault at `/srv/earbridge/keys/tab-relay-ca/root-ca.key` and `client-ca.key` (root only, mode 600, covered by the restic backup). Only the certificates stay in `~/.tab-relay-pki`. To issue a certificate, copy the needed key back for that one step and delete it afterwards. The scripts print the exact commands when the key is missing.
- **The server key** lives only on the server: in the EarBridge vault at `/srv/earbridge/tab-relay/tls/server.key`, the working copy, plus an archive copy in `keys/tab-relay-ca/server.key`. When you re-issue the server cert, `02-make-server-cert.sh` makes a new key on the Mac. Deploy it, then delete `server/server.key` and `deploy/server.key`.
- **A browser's client key** lives only in that machine's certificate store (macOS Keychain / NSS). After importing `client.p12`, delete `client.key`, `client.p12` and `p12-password.txt`.
- On macOS, allow Google Chrome to use the key with **Always Allow**. The permission is tied to Chrome's code signature (Team ID `EQHXZ8M8AV`), so any other program still gets a password prompt.

The server checks every request. The client cert must chain to the **client CA** (a cert signed directly by the root is refused), allow client auth, and not be listed in `revoked.txt`. The server re-reads `revoked.txt` within seconds, without a restart.

Each extension client id is bound to the certificate that first pushed its state. Another certificate can't push state for it, fetch or ack its commands, or upload captures in its name. Any authorized browser can use the web UI.

## 2. Run the server

Requires Node.js 18+ (tested with 22).

1. Copy `~/.tab-relay-pki/deploy/` (`server.crt`, `server.key`, `clients-ca.pem`, `revoked.txt`) to the server, e.g. to `server/tls/` (mode 700).
2. Set `TAB_RELAY_TLS_DIR=tls` in `server/.env`. A relative path is resolved from `server/`.
3. Start it:

```bash
cd server
npm install
npm start          # https://127.0.0.1:8643, client certificates required
```

Optional settings, either in `server/.env` or as environment variables:

- `PORT` (default 8643)
- `HOST` (default `127.0.0.1`; keep it on loopback and use the SSH tunnel)
- `TAB_RELAY_DB` (default `server/data/tab-relay.db`)
- `TAB_RELAY_OFFLINE_DIR`: where offline copies are stored (default `server/data/offline/`)
- `MAX_OFFLINE_MB`: the size limit for one captured page (default 200)
- `TAB_RELAY_META_FETCH=0`: turns off the server-side description fetch (see "Page descriptions" below)

### Keep it running

**tmux** (simplest):

```bash
./run-server.sh                          # (re)starts it in tmux session "tab-relay-server"
tmux attach -t tab-relay-server          # view logs; detach with Ctrl-b d
```

**systemd --user** (starts on boot, no sudo):

```bash
mkdir -p ~/.config/systemd/user
cp deploy/tab-relay.service ~/.config/systemd/user/   # adjust WorkingDirectory if needed
systemctl --user daemon-reload
systemctl --user enable --now tab-relay
loginctl enable-linger "$USER"     # keep running while logged out
journalctl --user -u tab-relay -f  # logs
```

Use only one of the two, because both bind to port 8643.

### Tests

```bash
cd server && npm test
```

The tests build a throwaway PKI with the real `pki/` scripts and talk to the server over mutual TLS, exactly as in production. They need OpenSSL 3 on `PATH`.

There is also an optional end-to-end check, `scripts/e2e.js` (setup instructions are in the comments at the top of the file). It runs two headless Chromium profiles with the real extension, each with its own client certificate, against a throwaway mTLS server, and checks:

- saving a page offline, and archive + offline
- drag-and-drop move in the UI
- reading the offline copy while the site is down
- restoring from the archive, and delete

Set `E2E_REAL_URL=https://…` to also capture a real website.

## 3. Set up each machine with a browser

**macOS:**
1. Run once: `echo "127.0.0.1 tab-relay" | sudo tee -a /etc/hosts`
2. Trust the root CA: `security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db ~/.tab-relay-pki/root/ca.crt`
3. Issue a client cert for the machine (`pki/04-make-client-cert.sh <name>`) and import it. The script prints the exact `security import …` command; the password is in `p12-password.txt`. Then delete `client.key`, `client.p12` and `p12-password.txt`. When Chrome first uses the key, macOS asks for the login keychain password: choose **Always Allow**.
4. Open the tunnel. For EarBridge, `mount-earbridge-projects.sh` opens it after mounting (`… tunnel` opens only the tunnel). By hand: `ssh -f -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8643:127.0.0.1:8643 <user>@<server>`.

**Linux:** Chrome uses the NSS database.
- Import the client cert: `pk12util -d sql:$HOME/.pki/nssdb -i client.p12`
- Trust the root: `certutil -d sql:$HOME/.pki/nssdb -A -t C,, -n tab-relay-root -i ca.crt`
- Add the hosts entry and open the tunnel as on macOS.

**Install the extension** (in every Chrome profile):
1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension/` folder.
3. The options page opens automatically. If it doesn't, open it from the extension's **Details → Extension options**.
   - **Server URL** is already `https://tab-relay:8643`. Only `https://` is accepted.
   - Fill in **Machine name**, e.g. `MacBook`.
   - **Profile label** is optional, e.g. `Work`. Chrome doesn't tell extensions the profile name, so you can set it here.
4. Click **Save & sync** and allow access to the server when Chrome asks. The page should report "Connected with certificate "<name>"".
5. Open the web UI once (toolbar icon). When Chrome asks, choose the "Tab Relay: <name>" certificate.

   Chrome remembers that choice until it restarts, and the extension's background requests depend on it. To pick the certificate automatically, set the Chrome policy `AutoSelectCertificateForUrls` to `{"pattern":"https://tab-relay:8643","filter":{"ISSUER":{"CN":"Tab Relay Client CA"}}}`.

After updating the extension, click the reload icon on its card in `chrome://extensions` on every machine.

Repeat this for each Chrome profile you want to see. Each profile gets its own stable client id. The Google account is read with `chrome.identity.getProfileUserInfo`. If the profile isn't signed in to Chrome, it shows as "not signed in".

## 4. Use the web UI

Open `https://tab-relay:8643/`, or click the extension's toolbar icon. There is no login: the browser's client certificate is the credential, and its name is shown in the header.

- Tabs are shown as a **table** with the columns **URL** (shortened; hover for the full URL; click to open), **Title** and **Description** (a 1–2 sentence summary of the page; "—" when unknown). Machine → profile → window are **group header rows** with their own checkboxes. The Archive table adds an **Archived** column and groups by machine → profile → date. **Tree view** in the toolbar switches back to the old tree; the choice is remembered.
- **One line per tab:** every tab row is a single line in both tables, grouped or flat. Of the width left after the checkbox and button columns, URL gets 25 %, Title 25 % and Description 50 %. Long text ends with "…": hover a cell for the full text, shown as a popover when it's cut off, otherwise as the browser tooltip.
- **Row buttons** (between the checkbox and the URL) act on that one tab, using the same server actions as the toolbar:
  - **Delete** (trash) closes the tab without archiving, after a confirmation.
  - **Save offline** (download arrow) saves an MHTML copy. It shows a spinner while saving and a green ✓ once a copy exists; clicking ✓ saves a fresh copy. It is disabled for pages that can't be captured (`chrome://`, `about:`, extension pages).
  - **Archive** (box) closes the tab and keeps it in the Archive.
  - Archived rows have **Delete permanently** and **Restore** (to the Target client) instead.
  - Each button's tooltip names its action, a message confirms the result or shows the error, and only that tab is deselected; other checked rows stay checked.
- **Sorting:** click the **URL**, **Title**, **Description** (or **Archived**) column headers. Each click cycles ascending ▲ → descending ▼ → original browser order.
  - URL sorts by site (host without `www.`), then by the full URL.
  - Tabs without a title or description go last.
  - Sorting applies within each window (and each archive date), so the machine → profile → window grouping stays.
  - **Flat list (no grouping)** in the toolbar shows all tabs as one list, so a sort applies across everything. Each row then shows its source machine/profile, and drag targets appear as chips above the table.
  - The sort and the flat setting are remembered in the browser.
- Tick checkboxes on machines, profiles, windows or single tabs. The filter box narrows the tree. All toolbar buttons are bulk actions on the current selection.
- Hovering over any tab, window, profile or machine shows quick buttons for that node: **Move, Archive, Archive+offline, Offline, Delete**. Archive nodes show **Restore** and **Delete**.
- Pick a **Target** client. With **new window** ticked, the tabs open in new windows, one per source window, so moving a whole profile keeps its window layout.

**Live tabs**
- **Open on target** opens copies of the selected tabs on the target.
- **Move to target** opens the tabs on the target. The source tabs close only after the target confirms that every tab opened.
- **Drag and drop:** drag a tab, window, profile or machine onto another profile (or onto a machine that has only one profile) to move it there. Hold **Ctrl** (or Alt) while dropping to copy instead. If you drag a selected tab, the whole selection goes with it.
- **Archive** moves the URLs (with title, icon, description, source and date) to the **Archive** section and closes the tabs to free memory. It is instant. The archive is grouped by source machine → profile → date.
- **Save offline** captures the pages as MHTML (`chrome.pageCapture`) and stores them on the server, to read later and, eventually, search. The tabs stay open. This takes about 5–15 s per page, because discarded tabs are reloaded first.
- **Archive + save offline** does both, one tab at a time: capture, upload, then close that tab right away. If a page can't be captured (e.g. `chrome://` pages), it is still archived, just without a copy, and closed at the end.
  - If Chrome restarts the extension's worker mid-way, the capture resumes with the tabs that have no copy yet; nothing is captured twice.
- **Delete** closes the tabs without archiving them, after a confirmation.
- **Save snapshot** stores the selected tabs (URL, title, pinned state, source). Snapshots are listed on the right. **Restore** opens a snapshot in a new window on the chosen client.
- Tabs waiting to be closed are greyed out and marked *moving…*, *archiving…* or *closing…*.

**Archive**
- Select archived tabs (at any level), then click **Restore to target**. The tabs open in new windows on the target and leave the archive once they have opened. You can also drag archived tabs onto a profile.
- **Delete permanently** removes archived tabs, and their offline copies, after a confirmation.

**Offline copies**
- Tabs with a saved copy show a blue **offline** badge with the size. This applies to live tabs (matched by URL) and to archived tabs. Click the badge to read the copy.
- The **Offline copies** panel lists every copy, with its size and the total. Each copy has these links:
  - **title**: read the copy
  - **mhtml**: the raw archive as `multipart/related`
  - **⬇**: download the `.mhtml` file
  - **✕**: delete the copy
- Copies stay readable after the tab is closed or the site goes down. They are only removed when you delete them.
- **What a copy holds:** the page as it was rendered at capture time: its HTML, CSS and loaded images, without scripts.
  - Media streams aren't included. A YouTube copy has the title, channel, description and the comments loaded so far, but no video.
  - Lazy-loaded images that were never scrolled into view are missing.
- **Text for search:** when a copy is uploaded, the server extracts its plain text and stores it in the `page_text` table (`GET /api/offline/:id/text`).
  - Scripts, styles, navigation and footers are dropped, and each block becomes one line.
  - Older copies get their text in the background when the server starts.
  - Pages drawn entirely by scripts (e.g. Telegram Web), PDFs and some sign-in pages have no extractable text.
  - Full-text search over this table (e.g. SQLite FTS5) is planned.
- Chrome won't display MHTML loaded over http(s); it always downloads it. So the server unpacks the archive: the reader view serves the saved HTML, and its images, CSS and frames come from the same copy. Scripts are disabled (`CSP: sandbox; script-src 'none'`). The downloaded `.mhtml` opens in Chrome as a file.

**Other**
- A green dot means the client was in contact within the last 30 s.
- Offline clients have a **Remove** button, e.g. for a stale duplicate of a profile. It asks for confirmation, then deletes the client with its windows, tabs and commands.
  - Its archived tabs and offline copies are kept.
  - Other clients' commands that were waiting on it (e.g. the close half of a move) are cancelled.
  - **Remove offline clients…** in the toolbar does the same for every offline client not seen for N days.
- **Recent commands** shows the queue status: pending, delivered, done, failed, or cancelled.

## How it works

### Page descriptions

No AI service is involved; descriptions come from the pages themselves.

1. **Extension (main source):** when a tab finishes loading, and for already-open tabs at startup, it runs a small function in the page with `chrome.scripting.executeScript`. The function returns:
   - `<meta name="description">`, otherwise `og:description`, otherwise `twitter:description`;
   - otherwise the first paragraph with at least 40 characters that isn't in the nav, header or footer.

   Results are cached per URL (in `chrome.storage.session`) and sent with the state push. Pages extensions can't script are skipped: `chrome://`, the Web Store, other extensions, `file://`, and error and PDF pages.
2. **Server `page_meta` table:** descriptions are stored per URL, so archived tabs and offline copies keep theirs after the tab is closed. They are trimmed to about 200 characters at a word boundary. A description from the live page always wins.
3. **Server fetch fallback:** used for http(s) tabs without a description, e.g. discarded or unloaded tabs, or pages whose description is empty. The server fetches the page itself, applies the same rules, and limits itself as follows:
   - waits 15 s first, to give the extension a chance;
   - 2 requests at a time, at most 1 request per host every 2 s, at most 500 queued;
   - 5 s deadline, reads at most 512 KB, at most 3 redirects, HTML only;
   - honours the page's charset (e.g. windows-1251).

   It is **LAN-safe**: every resolved address, including IP-literal hosts and every redirect hop, is checked. Private, loopback, link-local, CGNAT, multicast and reserved ranges (IPv4 and IPv6, including v4-mapped) are refused, and the connection goes to the address that was checked. So LAN pages such as `192.168.x.x` or `localhost` never get a server-side description. A failed fetch is retried after 24 h at the earliest.
4. **Offline copies:** when an MHTML capture is uploaded, its HTML provides a description if the URL had none.

- The extension pushes the full tab state on tab and window events (debounced by 1 s) and every 10 s. It polls `GET /api/clients/:id/commands` every 3 s. A `chrome.alarms` tick every 30 s restarts the loop if Chrome suspended the service worker.
- Once delivered, a command isn't sent again unless it stays unacked for 60 s. The extension also remembers which command ids it has already run, so a lost ack doesn't make it open the tabs twice.
- In a move, each close command depends on the open command. The server releases the close only after the open is acked as successful. If the open fails, the close is cancelled.
- In archive + offline, the close depends on the capture with mode `finish`: it runs once the capture is over, even if some pages failed, because the archive already holds the URLs.
- Offline capture: the server queues a `capture` command for the source client. The extension reloads discarded tabs if needed, calls `chrome.pageCapture.saveAsMHTML`, and streams each page to `POST /api/clients/:id/offline`. The server writes the file to `server/data/offline/` and the metadata to SQLite. The upload size is capped by `MAX_OFFLINE_MB`.
- Auth: mutual TLS only. TLS requires a client certificate, and every route, the web UI and `/api/health` included, also checks the issuer, the client-auth usage and revocation (`server/src/mtls.js`). There is no token, and offline-copy links carry no credentials. The extension sends its fetches with `credentials: 'include'`, which Chrome needs before it presents a client certificate.

### API summary

| Method & path | Purpose |
|---|---|
| `POST /api/clients/:id/state` | extension: full state push `{machine, profile:{email,label}, windows:[{id,focused,tabs:[…]}]}` |
| `GET /api/clients/:id/commands` | extension: fetch pending commands |
| `POST /api/commands/:id/ack` | extension: `{ok, result \| error}` |
| `GET /api/tree` | all clients → windows → tabs, with `online` |
| `POST /api/actions/open` / `move` | `{tabs:[{clientId,tabId}], targetClientId, newWindow}` |
| `POST /api/actions/close` | delete (close, no archive): `{tabs:[{clientId,tabId}]}` |
| `POST /api/actions/archive` | `{tabs, offline?}` → archive items and capture/close commands |
| `POST /api/actions/offline` | `{tabs}` → capture commands |
| `GET /api/archive` | archived items (with source and the linked offline copy) |
| `POST /api/archive/restore` | `{ids, targetClientId, newWindow?, remove?}` |
| `POST /api/archive/delete` | `{ids}` → permanent delete, including the offline copies |
| `POST /api/clients/:id/offline?tabId=&commandId=` | extension: upload MHTML (raw body, `X-Tab-Url` / `X-Tab-Title` URI-encoded) |
| `GET /api/offline` | offline copies and their total size |
| `GET /api/whoami` | `{auth: 'mtls', name}`: the name (CN) of the caller's client certificate |
| `GET /api/meta?url=` | the stored description for a URL (source: page / fetch / mhtml, last fetch error) |
| `GET /api/offline/:id/view` · `/res/:n` · `/raw` · `/download` | reader view, its parts, raw `multipart/related`, download |
| `GET /api/offline/:id/text` | the copy's extracted plain text `{id, url, title, chars, extractedAt, text}` |
| `DELETE /api/offline/:id` | delete an offline copy |
| `POST /api/commands` | raw command `{clientId, type:'open', urls, newWindow}` or `{clientId, type:'close', tabIds}` |
| `GET /api/commands` | recent commands and their status |
| `GET/POST /api/snapshots`, `POST /api/snapshots/:id/restore`, `DELETE /api/snapshots/:id` | snapshots |
| `DELETE /api/clients/:id` | remove a client (windows, tabs, commands; archive and offline copies are kept) |
| `POST /api/clients/prune` | `{olderThanDays}` → remove offline clients not seen for that long (0 = all offline) |

## Українською

**Tab Relay** переносить вкладки Chrome між комп'ютерами та профілями з будь-якої мережі.

> **Вимога безпеки: лише захищені автентифіковані з'єднання.**
> - Tab Relay працює тільки по HTTPS із взаємною TLS-автентифікацією (клієнтські сертифікати). Режиму HTTP, спільного токена й анонімних маршрутів немає.
> - Без своїх сертифікатів (`TAB_RELAY_TLS_DIR`) сервер не запускається.
> - Сервер слухає лише `127.0.0.1:8643` і пускає тільки клієнтів із сертифікатом від Tab Relay Client CA. Без сертифіката не відкриється навіть сторінка інтерфейсу.
> - Браузери й агенти під'єднуються лише через SSH-тунель (автентифікація SSH-ключами).
>
> Будь-які зміни мають зберігати це правило.

1. **Сертифікати:** запустіть `pki/01-make-root-ca.sh`, `02-make-server-cert.sh`, `03-make-client-ca.sh`, а потім `04-make-client-cert.sh <ім'я>` для кожної машини з браузером. Відкликає сертифікат `pki/revoke-client-cert.sh <ім'я>`. Усе зберігається в `~/.tab-relay-pki`, поза репозиторієм.
2. **Сервер:** скопіюйте `~/.tab-relay-pki/deploy/` на сервер (наприклад, у `server/tls/`), пропишіть `TAB_RELAY_TLS_DIR=tls` у `server/.env`, потім виконайте `cd server && npm install && npm start`. Щоб сервер працював постійно, запустіть `./run-server.sh` (tmux-сесія `tab-relay-server`) або встановіть systemd-юніт `deploy/tab-relay.service`.
3. **Машина з браузером (macOS):**
   - додайте `127.0.0.1 tab-relay` в `/etc/hosts`;
   - додайте кореневий сертифікат у довірені (`security add-trusted-cert …`);
   - імпортуйте `client.p12` (`security import …`, точну команду друкує скрипт 04);
   - відкрийте SSH-тунель (`mount-earbridge-projects.sh` або `… tunnel`).
4. **Розширення:** відкрийте `chrome://extensions`, увімкніть **Режим розробника** (Developer mode), натисніть **Завантажити розпаковане** (Load unpacked) і виберіть папку `extension/`. URL сервера вже стоїть: `https://tab-relay:8643` (приймається лише `https://`). Вкажіть назву машини й натисніть **Save & sync**. Потім один раз відкрийте веб-інтерфейс і виберіть сертифікат «Tab Relay: <ім'я>». Повторіть це для кожного профілю Chrome.
5. **Веб-інтерфейс:** відкрийте `https://tab-relay:8643/` (або натисніть значок розширення). Вводити нічого не треба: вас упізнає сертифікат браузера. Дерево показує машину → профіль → вікно → вкладки, а під ним розділ **Archive** (архів).
   - **Перенесення:** позначте вкладки, вікно або цілий профіль, виберіть цільовий клієнт і натисніть «Move to target». Те саме можна зробити перетягуванням на вузол профілю іншої машини (з Ctrl вкладки копіюються).
   - **Архів:** «Archive» закриває вкладки й зберігає їх на сервері (групування: машина → профіль → дата). «Restore to target» відкриває їх знову на вибраному клієнті, «Delete permanently» видаляє назавжди.
   - **Офлайн-копії:** «Save offline» зберігає сторінку як MHTML на сервері, а «Archive + save offline» робить те саме й одразу архівує вкладку. Значок **offline** відкриває збережену копію навіть тоді, коли сайт недоступний. Розмір копій видно на панелі «Offline copies», там же їх можна видалити.
   - **Видалення:** «Delete» закриває вкладки без архівування (після підтвердження).
   - **Таблиця:** вкладки показано таблицею з колонками URL, назва та короткий опис сторінки. Опис береться з самої сторінки (meta description / og:description / перший абзац), а якщо вкладка не завантажена — сервер завантажує сторінку сам (лише публічні адреси, не локальна мережа). Кнопка «Tree view» повертає старий вигляд дерева.
   - Після оновлення розширення натисніть «Оновити» (reload) на його картці в `chrome://extensions`.
