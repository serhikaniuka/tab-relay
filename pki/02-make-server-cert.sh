#!/usr/bin/env bash
# Issue the Tab Relay server's TLS certificate, signed by the root CA.
# Default names: tab-relay, localhost, 127.0.0.1, ::1 (browsers reach the server as https://tab-relay:8643
# through an SSH tunnel, with "127.0.0.1 tab-relay" in /etc/hosts). Extra names can be added:
#
#   pki/02-make-server-cert.sh                            # default names
#   pki/02-make-server-cert.sh DNS:earbridge.lan IP:192.168.1.119
#   SERVER_DAYS=825 FORCE=1 pki/02-make-server-cert.sh    # re-issue (e.g. before it expires)
source "$(dirname "$0")/common.sh"

DAYS="${SERVER_DAYS:-825}"          # macOS refuses TLS server certs valid for more than 825 days
root="$PKI_DIR/root"; dir="$PKI_DIR/server"; mkdir -p "$dir"
need_ca_key "$root/ca.key" root-ca 01-make-root-ca.sh
guard_new "$dir/server.key" "$dir/server.crt"

san="DNS:tab-relay, DNS:localhost, IP:127.0.0.1, IP:::1"
for extra in "$@"; do
  [[ "$extra" =~ ^(DNS|IP):[A-Za-z0-9.:*-]+$ ]] || die "bad name '$extra' (use DNS:host or IP:addr)"
  san="$san, $extra"
done

new_key "$dir/server.key"
"$OPENSSL" req -new -key "$dir/server.key" -out "$dir/server.csr" -subj "/O=$ORG/CN=tab-relay"
sign_csr "$dir/server.csr" "$dir/server.crt" "$root/ca.crt" "$root/ca.key" "$DAYS" "basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = $san
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid"
rm -f "$dir/server.csr"
"$OPENSSL" verify -CAfile "$root/ca.crt" "$dir/server.crt" >/dev/null || die "verification failed"
bundle

say "Server cert: $dir/server.crt  (valid until $(enddate_of "$dir/server.crt"))"
say "Names:       $san"
say "Deploy bundle for the server (TAB_RELAY_TLS_DIR): $PKI_DIR/deploy/"
