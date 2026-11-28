# Shared helpers for the Tab Relay PKI scripts. Sourced, not run.
#
# Layout of $PKI_DIR (default ~/.tab-relay-pki, mode 700; never inside the git repo):
#   root/ca.key, root/ca.crt              root CA (signs the server cert and the client CA)
#   server/server.key, server/server.crt  TLS cert of the Tab Relay server (host "tab-relay")
#   client-ca/ca.key, client-ca/ca.crt    intermediate CA that signs browser client certs / CSRs
#   clients/<name>/…                      one folder per browser/machine (key, csr, crt, p12)
#   issued.txt                            serial <TAB> name <TAB> notAfter, one line per client cert
#   revoked.txt                           revoked client cert serials (hex, one per line)
#   deploy/                               what the server needs (TAB_RELAY_TLS_DIR): server.crt (full
#                                         chain), server.key, clients-ca.pem, revoked.txt
set -euo pipefail

PKI_DIR="${TAB_RELAY_PKI_DIR:-$HOME/.tab-relay-pki}"
OPENSSL="${OPENSSL:-openssl}"
ORG="${TAB_RELAY_PKI_ORG:-Tab Relay}"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

"$OPENSSL" version 2>/dev/null | grep -q '^OpenSSL 3' || die "OpenSSL 3.x is required (found: $("$OPENSSL" version 2>&1 || true))"

umask 077
mkdir -p "$PKI_DIR"
chmod 700 "$PKI_DIR"

# CA private keys are kept offline (on EarBridge: /srv/earbridge/keys/tab-relay-ca/{root-ca,client-ca}.key,
# in the encrypted vault). need_ca_key explains how to bring one back for a signing step.
need_ca_key() {   # $1 key path, $2 CA dir name (root | client-ca), $3 script that creates it
  [ -f "$1" ] && return 0
  if [ -f "$(dirname "$1")/ca.crt" ]; then
    die "$1 is not here: the CA key is kept offline. Copy it back for this step, then delete it again:
  ssh serhiy@<earbridge> 'sudo cat /srv/earbridge/keys/tab-relay-ca/$2.key' > '$1' && chmod 600 '$1'
  … run this script …
  rm '$1'"
  fi
  die "no CA in $(dirname "$1") (run pki/$3 first)"
}

# Refuse to overwrite existing material unless FORCE=1.
guard_new() {
  local f
  for f in "$@"; do
    [ -e "$f" ] && [ "${FORCE:-0}" != 1 ] && die "$f already exists (set FORCE=1 to replace it)"
  done
  return 0
}

new_key() { "$OPENSSL" genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1"; chmod 600 "$1"; }
rand_serial() { printf '0x%s' "$("$OPENSSL" rand -hex 16)"; }
serial_of() { "$OPENSSL" x509 -in "$1" -noout -serial | cut -d= -f2 | tr 'a-f' 'A-F'; }
enddate_of() { "$OPENSSL" x509 -in "$1" -noout -enddate | cut -d= -f2; }

# Sign a CSR. $1 csr, $2 out crt, $3 CA crt, $4 CA key, $5 days, $6 extension text (an openssl config section body).
sign_csr() {
  local ext; ext=$(mktemp); printf '[ext]\n%s\n' "$6" > "$ext"
  "$OPENSSL" x509 -req -in "$1" -out "$2" -CA "$3" -CAkey "$4" -set_serial "$(rand_serial)" \
    -days "$5" -sha256 -extfile "$ext" -extensions ext
  rm -f "$ext"
  chmod 644 "$2"
}

# Rebuild deploy/ from whatever exists. Safe to call any time.
bundle() {
  local d="$PKI_DIR/deploy"
  mkdir -p "$d"
  if [ -f "$PKI_DIR/server/server.crt" ] && [ -f "$PKI_DIR/root/ca.crt" ]; then
    cat "$PKI_DIR/server/server.crt" "$PKI_DIR/root/ca.crt" > "$d/server.crt"
  fi
  # The server key is kept only on the server (EarBridge vault) once deployed; copy it while it is here.
  if [ -f "$PKI_DIR/server/server.key" ]; then cp "$PKI_DIR/server/server.key" "$d/server.key"; fi
  if [ -f "$PKI_DIR/client-ca/ca.crt" ] && [ -f "$PKI_DIR/root/ca.crt" ]; then
    cat "$PKI_DIR/client-ca/ca.crt" "$PKI_DIR/root/ca.crt" > "$d/clients-ca.pem"
  fi
  touch "$PKI_DIR/revoked.txt"
  cp "$PKI_DIR/revoked.txt" "$d/revoked.txt"
  chmod 600 "$d"/* 2>/dev/null || true
}
