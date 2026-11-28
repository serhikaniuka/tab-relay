# Tab Relay on EarBridge (Raspberry Pi 4, Debian 12 arm64)

The server runs as a system service on EarBridge. Its data and TLS keys live in the encrypted vault
(`/srv/earbridge`), which is also backed up by `earbridge-backup` (restic). Browsers reach it through an SSH
tunnel (`mount-earbridge-projects.sh tunnel`), as `https://tab-relay:8643`.

| What | Where |
|---|---|
| Node.js 22 (official arm64 tarball, SHA256-checked) | `/opt/node` → `/opt/node-v22.*-linux-arm64` |
| Code (`server/` only, `npm ci --omit=dev`), owned by root | `/opt/tab-relay/server` |
| Database, offline copies | `/srv/earbridge/tab-relay/data/` (user `tabrelay`, mode 700) |
| TLS: `server.crt`, `clients-ca.pem`, `revoked.txt` from `~/.tab-relay-pki/deploy/`; `server.key` exists only here | `/srv/earbridge/tab-relay/tls/` (mode 600) |
| Offline PKI keys: `root-ca.key`, `client-ca.key`, archive copy of `server.key` | `/srv/earbridge/keys/tab-relay-ca/` (root, 600) |
| systemd unit (hardened, user `tabrelay`, 127.0.0.1:8643) | `/etc/systemd/system/tab-relay.service` ← `tab-relay.service` |
| Start after vault unlock / stop before lock | `/etc/earbridge/vault.d/{unlock,lock}.d/50-tab-relay` ← `vault-*-50-tab-relay` |

The unit has `ConditionPathIsMountPoint=/srv/earbridge`, so after a reboot it stays down until the vault is
unlocked; the unlock hook then starts it.

Update the code from a Mac checkout:

```bash
COPYFILE_DISABLE=1 tar -czf - server/package.json server/package-lock.json server/src server/public \
  | ssh serhiy@<earbridge> 'sudo tar -C /opt/tab-relay -xzf - --no-same-owner &&
      cd /opt/tab-relay/server && sudo env PATH=/opt/node/bin:$PATH npm ci --omit=dev &&
      sudo chown -R root:root /opt/tab-relay && sudo systemctl restart tab-relay'
```

Revoking a client certificate: `pki/revoke-client-cert.sh <name>`, then copy `~/.tab-relay-pki/deploy/revoked.txt`
to `/srv/earbridge/tab-relay/tls/` (owner `tabrelay`, mode 600). No restart is needed.
