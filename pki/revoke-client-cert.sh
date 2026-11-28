#!/usr/bin/env bash
# Revoke a client certificate (lost laptop, retired browser). Adds its serial to revoked.txt and refreshes
# deploy/revoked.txt; copy that file to the server's TAB_RELAY_TLS_DIR. The server re-reads it on its own
# (within a few seconds) and answers 403 to that certificate from then on.
#
#   pki/revoke-client-cert.sh <name>        # every cert ever issued under that name (from issued.txt)
#   pki/revoke-client-cert.sh <serial-hex>
source "$(dirname "$0")/common.sh"

arg="${1:-}"; [ -n "$arg" ] || die "usage: $0 <name | serial>"
touch "$PKI_DIR/issued.txt" "$PKI_DIR/revoked.txt"
serials=$(awk -F'\t' -v n="$arg" '$2 == n {print $1}' "$PKI_DIR/issued.txt")
if [ -z "$serials" ]; then
  s=$(printf '%s' "$arg" | tr -d ':' | tr 'a-f' 'A-F')
  [[ "$s" =~ ^[0-9A-F]+$ ]] || die "no cert named '$arg' in issued.txt, and it isn't a hex serial"
  serials="$s"
fi
for s in $serials; do
  grep -qx "$s" "$PKI_DIR/revoked.txt" && { say "already revoked: $s"; continue; }
  printf '%s\n' "$s" >> "$PKI_DIR/revoked.txt"
  say "revoked: $s"
done
bundle
say "Now copy $PKI_DIR/deploy/revoked.txt to the server's TAB_RELAY_TLS_DIR."
